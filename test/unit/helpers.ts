// Два «устройства» в памяти: своё хранилище, своё ядро, общие часы. Пакет едет байтами — как через AirDrop.

import { Choice, Engine, KeyStore, Opened, Report } from "../../src/core/engine";
import { MemFs } from "../../src/core/fs";
import { bytesSource, Sink } from "../../src/core/package";
import { concat } from "../../src/core/bytes";
import type { Rules } from "../../src/core/paths";

export const PHRASE = "пепел ворон звезда соль ртуть сера луна";

let tick = 1_700_000_000_000;
export const clock = () => (tick += 1000);

export class MemKeys implements KeyStore {
	m = new Map<string, Uint8Array>();
	async get(id: string) {
		return this.m.get(id) ?? null;
	}
	async set(id: string, k: Uint8Array) {
		this.m.set(id, k);
	}
	async remove(id: string) {
		this.m.delete(id);
	}
}

export const DIR = ".obsidian/plugins/ars-sync";

export class Device {
	fs = new MemFs(clock);
	keys = new MemKeys();
	rules: Rules = { configDir: ".obsidian", syncConfig: false };
	engine: Engine;
	constructor(
		public id: string,
		public name: string,
	) {
		this.engine = this.make();
	}
	make() {
		return new Engine({ fs: this.fs, dir: DIR, rules: () => this.rules, deviceId: this.id, keys: this.keys, now: clock });
	}
	/** перезапуск Obsidian: ядро заново из файлов */
	async restart() {
		this.engine = this.make();
		await this.engine.load();
	}
	write(path: string, text: string | Uint8Array) {
		this.fs.set(path, text, clock());
	}
	read(path: string) {
		return this.fs.text(path);
	}
	/** файлы хранилища без служебных */
	vault(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [p, f] of [...this.fs.files].sort()) {
			if (p.startsWith(DIR + "/") || p.startsWith("Ars Sync/До сверки/")) continue;
			out[p] = Buffer.from(f.data).toString("utf8");
		}
		return out;
	}
	async pack(kind?: "changes" | "inventory"): Promise<Uint8Array> {
		const parts: Uint8Array[] = [];
		const sink: Sink = { write: async (b) => void parts.push(b.slice()) };
		await this.engine.build(sink, kind);
		return concat(parts);
	}
	async open(pkg: Uint8Array, join?: boolean): Promise<Opened> {
		return this.engine.open(bytesSource(pkg), join ? { name: this.name, phrase: PHRASE } : undefined);
	}
	async receive(pkg: Uint8Array, choice?: Choice, join?: boolean): Promise<Report> {
		const o = await this.open(pkg, join);
		return this.engine.apply(o, choice);
	}
}

/** пара: A создаёт и отправляет опись, B присоединяется («по каждому файлу»), потом обмен до конца */
export async function pair(a: Device, b: Device, choice: Choice = "newer") {
	await a.engine.createPair(a.name, PHRASE);
	const inv = await a.pack();
	const r = await b.receive(inv, choice, true);
	await settle(a, b);
	return r;
}

/** обмен A → B */
export async function send(a: Device, b: Device, choice?: Choice) {
	return b.receive(await a.pack(), choice);
}

/** обмен в обе стороны, пока есть что отправить */
export async function settle(a: Device, b: Device) {
	for (let i = 0; i < 6; i++) {
		await send(a, b);
		await send(b, a);
		await a.engine.scan();
		await b.engine.scan();
		if (a.engine.pending() === 0 && b.engine.pending() === 0) return;
	}
}
