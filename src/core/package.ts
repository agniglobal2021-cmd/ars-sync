// Формат пакета `.arspack` (версия 1).
//
//   шапка (открыто, 40 байт): «ARSSYNC1» · соль пары (16) · номер пакета (16, случайный)
//   кадры: [флаги 1 байт][длина шифра 4 байта][шифр AES-256-GCM]
//     флаги: бит 0 — последний кадр
//     проверка (AAD): шапка · номер кадра · флаги — кадр нельзя подменить, переставить, выбросить или обрезать
//   внутри кадра: [тип 1 байт][данные]
//     1 — опись (JSON, может идти несколькими кадрами подряд)
//     2 — содержимое файла: [номер записи 4 байта][байты], до 1 МБ
//     3 — конец (последний кадр)
//
// Ключ пакета — HKDF(ключ пары, номер пакета). Пакет не знает, как его везут: AirDrop, домашний узел, Wi-Fi.

import { concat, equalBytes, readU32, u32, utf8 } from "./bytes";
import { aesKey, packageKey, seal, unseal } from "./crypto";
import type { VV } from "./vv";

export const MAGIC = utf8("ARSSYNC1");
export const HEADER_SIZE = 40;
/** открытого текста в кадре — не больше 1 МБ */
export const FRAME = 1 << 20;

const T_MANIFEST = 1;
const T_DATA = 2;
const T_END = 3;

/** запись описи: один файл */
export interface Entry {
	/** путь */
	p: string;
	/** f — файл, t — удалён */
	k: "f" | "t";
	vv: VV;
	/** отпечаток (у удалённого — последний) */
	h: string;
	/** размер и время правки */
	s: number;
	m: number;
	/** что, по мнению отправителя, есть у получателя (база) */
	b?: string;
	/** содержимое едет в пакете */
	c?: 1;
	/** переименован из */
	from?: string;
	/** у удалённого: переименован в */
	to?: string;
	/** когда переименован */
	ra?: number;
	/** первая сверка: прежнюю версию получателя — в «До сверки» */
	as?: 1;
}

export interface Manifest {
	v: 1;
	/** changes — правки; inventory — опись без содержимого (первая сверка) */
	kind: "changes" | "inventory";
	/** номер пары */
	pair: string;
	from: { id: string; name: string };
	/** поколение описи отправителя: сменилось — там начали заново */
	epoch?: string;
	to: string | null;
	/** номер пакета у отправителя */
	seq: number;
	/** до какого номера дошли пакеты получателя */
	ack: number;
	/** каких файлов отправителю не хватает — пришли их целиком */
	need: string[];
	created: number;
	entries: Entry[];
}

export type PackageErrorCode = "format" | "key" | "broken" | "truncated";

export class PackageError extends Error {
	constructor(
		public code: PackageErrorCode,
		message: string,
	) {
		super(message);
	}
}

export interface Sink {
	write(b: Uint8Array): Promise<void>;
}

export interface Source {
	size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
}

export const bytesSource = (b: Uint8Array): Source => ({ size: b.length, read: async (o, n) => b.subarray(o, o + n) });

export class PackageWriter {
	private index = 0;
	private constructor(
		private sink: Sink,
		private key: CryptoKey,
		private header: Uint8Array,
	) {}

	static async start(sink: Sink, master: Uint8Array, salt: Uint8Array, nonce: Uint8Array): Promise<PackageWriter> {
		const header = concat([MAGIC, salt, nonce]);
		await sink.write(header);
		return new PackageWriter(sink, await aesKey(packageKey(master, nonce)), header);
	}

	private async frame(type: number, payload: Uint8Array, last = false) {
		const flags = last ? 1 : 0;
		const i = this.index++;
		const aad = concat([this.header, u32(i), new Uint8Array([flags])]);
		const ct = await seal(this.key, i, aad, concat([new Uint8Array([type]), payload]));
		await this.sink.write(concat([new Uint8Array([flags]), u32(ct.length), ct]));
	}

	async manifest(m: Manifest) {
		const json = utf8(JSON.stringify(m));
		for (let i = 0; i < json.length || i === 0; i += FRAME - 1) await this.frame(T_MANIFEST, json.subarray(i, i + FRAME - 1));
	}

	/** содержимое записи n — сколько угодно раз подряд, кусками */
	async data(n: number, bytes: Uint8Array) {
		const step = FRAME - 5;
		for (let i = 0; i < bytes.length; i += step) await this.frame(T_DATA, concat([u32(n), bytes.subarray(i, i + step)]));
	}

	async end() {
		await this.frame(T_END, new Uint8Array(0), true);
	}
}

export interface Header {
	bytes: Uint8Array;
	salt: Uint8Array;
	nonce: Uint8Array;
}

export async function readHeader(src: Source): Promise<Header> {
	if (src.size < HEADER_SIZE) throw new PackageError("format", "Это не пакет Ars Sync.");
	const bytes = (await src.read(0, HEADER_SIZE)).slice();
	if (!equalBytes(bytes.subarray(0, 8), MAGIC)) throw new PackageError("format", "Это не пакет Ars Sync.");
	return { bytes, salt: bytes.slice(8, 24), nonce: bytes.slice(24, 40) };
}

export type Frame = { type: "manifest"; json: Uint8Array } | { type: "data"; entry: number; bytes: Uint8Array } | { type: "end" };

/** кадры по порядку, расшифрованные и проверенные. Первый не открылся — чужой ключ; дальше — порча */
export async function* readFrames(src: Source, master: Uint8Array, header: Header): AsyncGenerator<Frame> {
	const key = await aesKey(packageKey(master, header.nonce));
	let at = HEADER_SIZE;
	let i = 0;
	for (;;) {
		if (at + 5 > src.size) throw new PackageError("truncated", "Пакет обрезан: он доехал не целиком.");
		const head = await src.read(at, 5);
		const flags = head[0];
		const len = readU32(head, 1);
		if (flags > 1 || len < 17 || len > FRAME + 64) throw new PackageError(i ? "broken" : "format", i ? "Пакет испорчен." : "Это не пакет Ars Sync.");
		if (at + 5 + len > src.size) throw new PackageError("truncated", "Пакет обрезан: он доехал не целиком.");
		const ct = (await src.read(at + 5, len)).slice();
		const aad = concat([header.bytes, u32(i), new Uint8Array([flags])]);
		const pt = await unseal(key, i, aad, ct);
		if (!pt) {
			if (i === 0) throw new PackageError("key", "Пакет не открылся: другая фраза или чужой пакет.");
			throw new PackageError("broken", "Пакет испорчен: часть его подменена или повреждена.");
		}
		at += 5 + len;
		i++;
		const last = flags === 1;
		const type = pt[0];
		if (type === T_MANIFEST) yield { type: "manifest", json: pt.subarray(1) };
		else if (type === T_DATA && pt.length >= 5) yield { type: "data", entry: readU32(pt, 1), bytes: pt.subarray(5) };
		else if (type === T_END && last) {
			if (at !== src.size) throw new PackageError("broken", "Пакет испорчен: после конца лишние данные.");
			yield { type: "end" };
			return;
		} else throw new PackageError("broken", "Пакет испорчен.");
		if (last) throw new PackageError("broken", "Пакет испорчен.");
	}
}
