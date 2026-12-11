// Ядро Ars Sync: опись и версии файлов, пакет правок, приём со слиянием, первая сверка.
// Не знает про Obsidian: работает с Fs (src/core/fs.ts). Всё служебное — в папке плагина, никуда не едет.
//
// Как устроено (подробно — README):
// - Опись: для каждого файла — отпечаток, размер, время и версия (счётчики правок по устройствам).
// - Знание о другом устройстве: какая версия файла у него точно есть (pv) и её отпечаток (ph).
//   Эта версия — база для слияния; её текст хранится снимком (только у текстов).
// - Пакет везёт файлы, у которых версия новее той, что есть у другого. Квитанция (ack) — до какого номера
//   дошли мои пакеты; по ней я узнаю, что у другого теперь есть.

import { b64, fromB64, fromUtf8, hex, random, utf8 } from "./bytes";
import { deriveMaster, hasher } from "./crypto";
import type { Fs } from "./fs";
import { HistoryItem, HISTORY_INTRO, historyBlock } from "./history";
import { mergeFile } from "./merge";
import { Entry, Manifest, PackageError, PackageWriter, readFrames, readHeader, Sink, Source } from "./package";
import { ASIDE, copyName, dirOf, fileKind, freePath, HISTORY, included, keepsSnapshot, Rules } from "./paths";
import { compare, covers, mergeVV, VV } from "./vv";

/** запись описи */
export interface Rec {
	k: "f" | "t";
	h: string;
	s: number;
	m: number;
	vv: VV;
	/** версия, которая точно есть у другого устройства */
	pv?: VV;
	/** её отпечаток */
	ph?: string;
	/** переименован из (пока другое устройство не узнало) */
	from?: string;
	/** у удалённого: переименован в */
	to?: string;
	/** когда переименован */
	ra?: number;
	/** первая сверка: другое устройство должно отложить свою версию */
	as?: 1;
	/** первая сверка: ждём версию другого устройства, свою тогда — в «До сверки» */
	y?: 1;
}

export interface State {
	v: 1;
	device: { id: string; name: string };
	pair?: { id: string; salt: string; created: number };
	peer?: { id: string; name: string; synced: boolean };
	clock: number;
	/** номер моего последнего пакета */
	seq: number;
	/** самый новый принятый пакет другого (его и подтверждаю) */
	lastIn: number;
	/** отправленное, пока без квитанции */
	sent: { seq: number; items: { p: string; vv: VV; h: string }[] }[];
	/** чего не хватает — попросить у другого */
	need: string[];
	/** принятые пакеты (номера) */
	applied: string[];
	index: Record<string, Rec>;
	/** подсказки Obsidian о переименованиях: новый путь → старый */
	hints: Record<string, string>;
	lastSent?: number;
	lastReceived?: number;
}

export interface KeyStore {
	get(pairId: string): Promise<Uint8Array | null>;
	set(pairId: string, key: Uint8Array): Promise<void>;
	remove(pairId: string): Promise<void>;
}

export interface EngineOptions {
	fs: Fs;
	/** служебная папка: `.obsidian/plugins/ars-sync` */
	dir: string;
	rules: () => Rules;
	deviceId: string;
	keys: KeyStore;
	now?: () => number;
}

export type Choice = "here" | "there" | "newer";

export interface FirstSync {
	same: number;
	differ: string[];
	onlyThere: string[];
	onlyHere: string[];
}

export interface Opened {
	id: string;
	manifest: Manifest;
	tmp: string;
	/** первая сверка: что отличается (спросить «Где свежее?», если есть различия) */
	first: FirstSync | null;
	/** этот пакет уже принят */
	repeat: boolean;
	/** этот пакет старее уже принятого — нового в нём нет */
	old: boolean;
	staged: Map<number, string>;
}

export interface Report {
	from: string;
	added: string[];
	updated: string[];
	merged: string[];
	conflicts: string[];
	deleted: string[];
	renamed: { from: string; to: string }[];
	aside: string[];
	asideDir: string;
	copies: string[];
	kept: string[];
	/** ждём с другого устройства (попросим в ответном пакете) */
	waiting: string[];
	/** первая сверка: сколько файлов уже совпадали */
	same: number;
	first: boolean;
}

export interface BuildResult {
	seq: number;
	kind: Manifest["kind"];
	files: number;
	withContent: number;
	bytes: number;
}

export class SyncError extends Error {
	constructor(
		public code: "nopair" | "nokey" | "pair" | "own" | "stranger" | "notforme" | "needjoin" | "notinventory" | "changed",
		message: string,
	) {
		super(message);
	}
}

const MAX_APPLIED = 100;

export function freshState(deviceId: string, name = ""): State {
	return { v: 1, device: { id: deviceId, name }, clock: 0, seq: 0, lastIn: 0, sent: [], need: [], applied: [], index: {}, hints: {} };
}

export class Engine {
	st: State;
	/** опись была от другого устройства (копия хранилища) — начата заново */
	wasReset = false;
	private now: () => number;

	constructor(private o: EngineOptions) {
		this.now = o.now ?? (() => Date.now());
		this.st = freshState(o.deviceId);
	}

	private get fs() {
		return this.o.fs;
	}
	private get stateFile() {
		return `${this.o.dir}/state.json`;
	}
	private snapPath(hash: string) {
		return `${this.o.dir}/snap/${hash}`;
	}

	// ── состояние ──

	async load() {
		if (await this.fs.exists(this.stateFile)) {
			try {
				const st = JSON.parse(await this.fs.readText(this.stateFile)) as State;
				if (st.v === 1 && st.device?.id === this.o.deviceId) {
					this.st = { ...freshState(this.o.deviceId), ...st };
					return;
				}
				// опись другого устройства (хранилище скопировано или восстановлено из бэкапа): начать заново
				this.wasReset = true;
				this.st = freshState(this.o.deviceId, st.device?.name ?? "");
			} catch {
				this.wasReset = true;
			}
		}
	}

	async save() {
		await this.fs.writeText(this.stateFile, JSON.stringify(this.st));
	}

	get paired(): boolean {
		return !!this.st.pair;
	}
	get name(): string {
		return this.st.device.name;
	}
	get peerName(): string {
		return this.st.peer?.name ?? "другом устройстве";
	}

	async setName(name: string) {
		this.st.device.name = name.trim();
		await this.save();
	}

	/** «Создать пару»: соль, ключ из фразы — в хранилище секретов */
	async createPair(name: string, phrase: string) {
		const salt = random(16);
		const id = hex(random(8));
		const key = deriveMaster(phrase, salt);
		await this.o.keys.set(id, key);
		this.st = freshState(this.o.deviceId, name.trim());
		this.st.pair = { id, salt: b64(salt), created: this.now() };
		await this.fs.removeDir(`${this.o.dir}/snap`);
		await this.save();
	}

	/** «Забыть пару»: ключ, опись и знание о другом устройстве — стираются; файлы хранилища не трогаются */
	async forget() {
		if (this.st.pair) await this.o.keys.remove(this.st.pair.id);
		this.st = freshState(this.o.deviceId, this.st.device.name);
		await this.fs.removeDir(`${this.o.dir}/snap`);
		await this.fs.removeDir(`${this.o.dir}/tmp`);
		await this.save();
	}

	/** подсказка от Obsidian: файл переименован */
	hintRename(from: string, to: string) {
		this.st.hints[to] = this.st.hints[from] ?? from;
		delete this.st.hints[from];
	}

	private bump(r: Rec) {
		this.st.clock++;
		r.vv = { ...r.vv, [this.o.deviceId]: this.st.clock };
	}

	// ── опись: что поменялось здесь ──

	private async hashFile(path: string): Promise<string> {
		const h = hasher();
		for await (const chunk of this.fs.readStream(path)) h.update(chunk);
		return h.hex();
	}

	/** сверить опись с файлами: правки, новые, удалённые, переименованные. Возвращает число изменений */
	async scan(): Promise<number> {
		const rules = this.o.rules();
		const files = (await this.fs.listFiles()).filter((f) => included(f.path, rules));
		const idx = this.st.index;
		const onDisk = new Set(files.map((f) => f.path));
		let changes = 0;
		const fresh: { path: string; h: string; s: number; m: number }[] = [];
		for (const f of files) {
			const r = idx[f.path];
			if (r && r.k === "f" && r.s === f.size && r.m === f.mtime) continue;
			const h = await this.hashFile(f.path);
			if (r && r.k === "f") {
				if (r.h !== h) {
					r.h = h;
					this.bump(r);
					changes++;
				}
				r.s = f.size;
				r.m = f.mtime;
				continue;
			}
			fresh.push({ path: f.path, h, s: f.size, m: f.mtime });
		}
		// исчезнувшие
		const gone = Object.keys(idx).filter((p) => idx[p].k === "f" && !onDisk.has(p) && included(p, rules));
		const goneSet = new Set(gone);
		// переименования: сначала подсказки Obsidian, потом — единственный файл с тем же отпечатком
		const byHash = new Map<string, string[]>();
		for (const p of gone) {
			const h = idx[p].h;
			if (idx[p].s > 0) byHash.set(h, [...(byHash.get(h) ?? []), p]);
		}
		const freshByHash = new Map<string, number>();
		for (const n of fresh) if (n.s > 0) freshByHash.set(n.h, (freshByHash.get(n.h) ?? 0) + 1);
		const now = this.now();
		for (const n of fresh) {
			let old: string | undefined = this.st.hints[n.path];
			if (old && !goneSet.has(old)) old = undefined;
			if (!old && n.s > 0 && freshByHash.get(n.h) === 1) {
				const cands = byHash.get(n.h);
				if (cands?.length === 1 && goneSet.has(cands[0])) old = cands[0];
			}
			changes++;
			const prev = idx[n.path];
			if (old) {
				goneSet.delete(old);
				const o = idx[old];
				const r: Rec = { ...o, k: "f", h: n.h, s: n.s, m: n.m, from: o.from ?? old, ra: now };
				delete r.to;
				if (prev?.k === "t") r.vv = mergeVV(r.vv, prev.vv);
				this.bump(r);
				idx[n.path] = r;
				const t: Rec = { k: "t", h: o.h, s: 0, m: now, vv: o.vv, to: n.path, ra: now };
				if (o.pv) t.pv = o.pv;
				if (o.ph) t.ph = o.ph;
				this.bump(t);
				idx[old] = t;
			} else {
				const r: Rec = { k: "f", h: n.h, s: n.s, m: n.m, vv: prev ? { ...prev.vv } : {} };
				// файл на месте удалённого: другое устройство знало удалённый — помним, что у него есть
				if (prev?.pv) r.pv = prev.pv;
				if (prev?.ph) r.ph = prev.ph;
				this.bump(r);
				idx[n.path] = r;
			}
		}
		for (const p of goneSet) {
			const r = idx[p];
			r.k = "t";
			r.s = 0;
			r.m = now;
			delete r.from;
			delete r.y;
			this.bump(r);
			changes++;
		}
		// удалённое помнить незачем, если другое устройство о файле не знало или уже знает об удалении
		// (старые пакеты не принимаются — по номеру, поэтому удалённое не воскреснет)
		const sent = this.sentPaths();
		for (const [p, r] of Object.entries(idx)) if (r.k === "t" && ((!r.pv && !r.ph && !sent.has(p)) || (r.pv && covers(r.pv, r.vv)))) delete idx[p];
		this.st.hints = {};
		return changes;
	}

	/** пути из пакетов, отправленных без квитанции: другое устройство, может быть, уже знает эти файлы */
	private sentPaths(): Set<string> {
		const out = new Set<string>();
		for (const s of this.st.sent) for (const it of s.items) out.add(it.p);
		return out;
	}

	/** записи, которые поедут в пакете правок */
	private outgoing(): { p: string; r: Rec }[] {
		const rules = this.o.rules();
		const out: { p: string; r: Rec }[] = [];
		const sent = this.sentPaths();
		for (const p of Object.keys(this.st.index).sort()) {
			const r = this.st.index[p];
			if (!included(p, rules) || r.y) continue;
			if (r.pv && covers(r.pv, r.vv)) continue;
			if (r.k === "t" && !r.pv && !r.ph && !sent.has(p)) continue;
			out.push({ p, r });
		}
		return out;
	}

	/** сколько правок ждёт отправки (после scan) */
	pending(): number {
		if (!this.st.peer?.synced) return Object.values(this.st.index).filter((r) => r.k === "f").length;
		return this.outgoing().length + this.st.need.length;
	}

	/** что будет отправлено: правки, а до первой сверки — опись */
	get nextKind(): Manifest["kind"] {
		return this.st.peer?.synced ? "changes" : "inventory";
	}

	// ── пакет ──

	async build(sink: Sink, kind: Manifest["kind"] = this.nextKind): Promise<BuildResult> {
		const pair = this.st.pair;
		if (!pair) throw new SyncError("nopair", "Сначала создай пару или присоединись к ней.");
		const key = await this.o.keys.get(pair.id);
		if (!key) throw new SyncError("nokey", "Ключа пары на этом устройстве нет. Забудь пару и присоединись заново той же фразой.");
		await this.scan();
		if (kind === "changes" && !this.st.peer?.synced) kind = "inventory";
		const entries: Entry[] = [];
		if (kind === "inventory") {
			for (const p of Object.keys(this.st.index).sort()) {
				const r = this.st.index[p];
				if (r.k === "f" && included(p, this.o.rules())) entries.push({ p, k: "f", vv: r.vv, h: r.h, s: r.s, m: r.m });
			}
		} else {
			for (const { p, r } of this.outgoing()) {
				const e: Entry = { p, k: r.k, vv: r.vv, h: r.h, s: r.s, m: r.m };
				if (r.ph) e.b = r.ph;
				if (r.k === "f" && (r.h !== r.ph || r.from)) e.c = 1;
				if (r.from) e.from = r.from;
				if (r.to) e.to = r.to;
				if (r.ra) e.ra = r.ra;
				if (r.as) e.as = 1;
				entries.push(e);
			}
		}
		const seq = this.st.seq + 1;
		const manifest: Manifest = {
			v: 1,
			kind,
			pair: pair.id,
			from: { id: this.o.deviceId, name: this.st.device.name },
			to: this.st.peer?.id ?? null,
			seq,
			ack: this.st.lastIn,
			need: [...this.st.need],
			created: this.now(),
			entries,
		};
		let bytes = 0;
		const counting: Sink = {
			write: async (b) => {
				bytes += b.length;
				await sink.write(b);
			},
		};
		const w = await PackageWriter.start(counting, key, fromB64(pair.salt), random(16));
		await w.manifest(manifest);
		const snaps = new Map<string, string>();
		let withContent = 0;
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			if (!e.c) continue;
			withContent++;
			const h = hasher();
			const keep = keepsSnapshot(e.p);
			const parts: Uint8Array[] = [];
			for await (const chunk of this.fs.readStream(e.p)) {
				h.update(chunk);
				if (keep) parts.push(chunk.slice());
				await w.data(i, chunk);
			}
			if (h.hex() !== e.h) throw new SyncError("changed", `Файл «${e.p}» поменялся, пока собирался пакет. Отправь ещё раз.`);
			if (keep) snaps.set(e.h, fromUtf8(concatParts(parts)));
		}
		await w.end();
		// после записи пакета — состояние
		this.st.seq = seq;
		if (kind === "changes") this.st.sent.push({ seq, items: entries.map((e) => ({ p: e.p, vv: e.vv, h: e.h })) });
		this.st.need = [];
		this.st.lastSent = this.now();
		for (const [h, text] of snaps) await this.saveSnap(h, text);
		await this.gcSnaps();
		await this.save();
		return { seq, kind, files: entries.length, withContent, bytes };
	}

	/** открыть пакет: расшифровать, проверить целиком, разложить содержимое во временную папку. Хранилище не меняется */
	async open(src: Source, join?: { name: string; phrase: string }): Promise<Opened> {
		const header = await readHeader(src);
		let key: Uint8Array;
		const pair = this.st.pair;
		if (pair) {
			if (b64(header.salt) !== pair.salt)
				throw new SyncError("pair", "Пакет от другой пары: его сделали с другой фразой. Если пару создавали заново — здесь «Забыть пару» и присоединиться.");
			const k = await this.o.keys.get(pair.id);
			if (!k) throw new SyncError("nokey", "Ключа пары на этом устройстве нет. Забудь пару и присоединись заново той же фразой.");
			key = k;
		} else {
			if (!join) throw new SyncError("needjoin", "Это устройство ещё не в паре. Нажми «Присоединиться к паре» и введи фразу.");
			key = deriveMaster(join.phrase, header.salt);
		}
		const id = hex(header.nonce);
		const tmp = `${this.o.dir}/tmp/${id}`;
		await this.fs.removeDir(tmp);
		const jsonParts: Uint8Array[] = [];
		let manifest: Manifest | null = null;
		const staged = new Map<number, string>();
		const hashes = new Map<number, ReturnType<typeof hasher>>();
		try {
			for await (const fr of readFrames(src, key, header)) {
				if (fr.type === "manifest") {
					if (manifest) throw new PackageError("broken", "Пакет испорчен.");
					jsonParts.push(fr.json.slice());
					continue;
				}
				if (!manifest) manifest = this.checkManifest(JSON.parse(fromUtf8(concatParts(jsonParts))) as Manifest, !!join);
				if (fr.type === "data") {
					const e = manifest.entries[fr.entry];
					if (!e || !e.c) throw new PackageError("broken", "Пакет испорчен.");
					const path = `${tmp}/${fr.entry}`;
					if (!staged.has(fr.entry)) {
						staged.set(fr.entry, path);
						hashes.set(fr.entry, hasher());
						await this.fs.writeBytes(path, new Uint8Array(0));
					}
					hashes.get(fr.entry)!.update(fr.bytes);
					await this.fs.appendBytes(path, fr.bytes);
				}
			}
			if (!manifest) throw new PackageError("broken", "Пакет испорчен.");
			// всё ли доехало и то ли
			manifest.entries.forEach((e, i) => {
				if (!e.c) return;
				const h = hashes.get(i);
				if (!h) {
					// пустой файл — без кадров
					if (e.s === 0) return;
					throw new PackageError("broken", "Пакет испорчен: не хватает файла.");
				}
				if (h.hex() !== e.h) throw new PackageError("broken", `Пакет испорчен: «${e.p}» не совпал с отпечатком.`);
			});
			for (const [i, e] of manifest.entries.entries()) {
				if (e.c && !staged.has(i)) {
					const path = `${tmp}/${i}`;
					await this.fs.writeBytes(path, new Uint8Array(0));
					staged.set(i, path);
				}
			}
		} catch (err) {
			await this.fs.removeDir(tmp);
			throw err;
		}
		if (!pair && join) {
			if (manifest.kind !== "inventory") {
				await this.fs.removeDir(tmp);
				throw new SyncError("notinventory", "Это не первый пакет пары. На другом устройстве нажми «Отправить опись» и пришли её сюда.");
			}
			await this.o.keys.set(manifest.pair, key);
			this.st = freshState(this.o.deviceId, join.name.trim());
			this.st.pair = { id: manifest.pair, salt: b64(header.salt), created: this.now() };
			await this.fs.removeDir(`${this.o.dir}/snap`);
			await this.save();
		}
		await this.scan();
		const repeat = this.st.applied.includes(id);
		const old = !repeat && !!this.st.peer && manifest.seq <= this.st.lastIn;
		const first = manifest.kind === "inventory" && !this.st.peer?.synced ? this.planFirst(manifest) : null;
		return { id, manifest, tmp, first, repeat, old, staged };
	}

	private checkManifest(m: Manifest, joining: boolean): Manifest {
		if (m?.v !== 1 || !Array.isArray(m.entries)) throw new PackageError("format", "Пакет новой версии Ars Sync. Обнови Ars Sync через BRAT.");
		if (!joining && this.st.pair && m.pair !== this.st.pair.id) throw new SyncError("pair", "Пакет от другой пары.");
		if (m.from.id === this.o.deviceId) throw new SyncError("own", "Это пакет, отправленный с этого же устройства. Его нужно принять на другом.");
		if (this.st.peer && m.from.id !== this.st.peer.id)
			throw new SyncError("stranger", `Пакет с «${m.from.name}», а пара — с «${this.st.peer.name}». Если там пару создавали заново — здесь «Забыть пару» и присоединиться.`);
		if (m.to && m.to !== this.o.deviceId) throw new SyncError("notforme", "Пакет предназначен другому устройству.");
		return m;
	}

	/** первая сверка: что совпадает, что отличается */
	private planFirst(m: Manifest): FirstSync {
		const theirs = new Map(m.entries.filter((e) => e.k === "f").map((e) => [e.p, e]));
		const rules = this.o.rules();
		const fs: FirstSync = { same: 0, differ: [], onlyThere: [], onlyHere: [] };
		for (const [p, e] of theirs) {
			const r = this.st.index[p];
			if (r?.k === "f") {
				if (r.h === e.h) fs.same++;
				else fs.differ.push(p);
			} else fs.onlyThere.push(p);
		}
		for (const [p, r] of Object.entries(this.st.index)) if (r.k === "f" && !theirs.has(p) && included(p, rules)) fs.onlyHere.push(p);
		return fs;
	}

	async discard(o: Opened) {
		await this.fs.removeDir(o.tmp);
	}

	// ── приём ──

	async apply(o: Opened, choice?: Choice): Promise<Report> {
		const m = o.manifest;
		const report: Report = {
			from: m.from.name,
			added: [],
			updated: [],
			merged: [],
			conflicts: [],
			deleted: [],
			renamed: [],
			aside: [],
			asideDir: "",
			copies: [],
			kept: [],
			waiting: [],
			same: 0,
			first: false,
		};
		const history: HistoryItem[] = [];
		const ctx: Ctx = { o, report, history, peerName: m.from.name, asideDir: "" };
		if (o.repeat || o.old) {
			await this.discard(o);
			return report;
		}
		if (o.first) {
			const differs = o.first.differ.length + o.first.onlyHere.length + o.first.onlyThere.length > 0;
			if (differs && !choice) throw new Error("Нужен ответ: где свежее");
			await this.applyFirst(m, choice ?? "here", ctx);
			report.first = true;
			report.same = o.first.same;
		} else {
			this.takeAck(m.ack);
			for (const p of m.need) {
				const r = this.st.index[p];
				if (r) {
					delete r.pv;
					delete r.ph;
				}
			}
			const order = m.entries.map((e, i) => ({ e, i }));
			// сначала переименования: файл встаёт на новое место, потом на нём — правка
			order.sort((a, b) => Number(!(a.e.from && a.e.k === "f")) - Number(!(b.e.from && b.e.k === "f")));
			for (const { e, i } of order) await this.applyEntry(e, o.staged.get(i), ctx);
		}
		this.st.peer = { id: m.from.id, name: m.from.name, synced: !!this.st.peer?.synced || m.kind === "changes" || !!o.first };
		this.st.lastIn = Math.max(this.st.lastIn, m.seq);
		this.st.applied = [...this.st.applied, o.id].slice(-MAX_APPLIED);
		this.st.need = [...new Set([...this.st.need, ...report.waiting])];
		this.st.lastReceived = this.now();
		if (history.length) await this.writeHistory(history);
		await this.discard(o);
		await this.gcSnaps();
		await this.save();
		return report;
	}

	/** квитанция: другое устройство приняло мои пакеты до номера ack */
	private takeAck(ack: number) {
		const done = this.st.sent.filter((s) => s.seq <= ack);
		this.st.sent = this.st.sent.filter((s) => s.seq > ack);
		for (const s of done)
			for (const it of s.items) {
				const r = this.st.index[it.p];
				if (!r) continue;
				if (!r.pv || !covers(r.pv, it.vv)) {
					r.pv = it.vv;
					r.ph = it.h;
				}
				if (covers(r.pv, r.vv)) {
					delete r.from;
					delete r.as;
					if (r.k === "t") delete this.st.index[it.p];
				}
			}
	}

	private async applyFirst(m: Manifest, choice: Choice, ctx: Ctx) {
		const idx = this.st.index;
		const rules = this.o.rules();
		const theirs = new Set<string>();
		for (const e of m.entries) {
			if (e.k !== "f") continue;
			theirs.add(e.p);
			const r = idx[e.p];
			if (r?.k === "f" && r.h === e.h) {
				// совпадает — общая версия
				r.vv = mergeVV(r.vv, e.vv);
				r.pv = e.vv;
				r.ph = e.h;
				if (keepsSnapshot(e.p)) await this.saveSnap(e.h, await this.fs.readText(e.p));
				continue;
			}
			if (r?.k === "f") {
				const mine = choice === "here" || (choice === "newer" && r.m >= e.m);
				if (mine) {
					r.vv = mergeVV(r.vv, e.vv);
					this.bump(r);
					r.pv = e.vv;
					r.ph = e.h;
					r.as = 1;
				} else {
					r.y = 1;
					ctx.report.waiting.push(e.p);
				}
				continue;
			}
			// есть только там
			if (choice === "here") {
				const t: Rec = { k: "t", h: e.h, s: 0, m: this.now(), vv: { ...e.vv }, pv: e.vv, ph: e.h, as: 1 };
				this.bump(t);
				idx[e.p] = t;
			} else ctx.report.waiting.push(e.p);
		}
		// есть только здесь
		for (const [p, r] of Object.entries(idx)) {
			if (r.k !== "f" || theirs.has(p) || !included(p, rules)) continue;
			if (choice === "there") {
				await this.putAside(p, ctx);
				delete idx[p];
			}
		}
		if (ctx.report.aside.length) ctx.history.push({ type: "aside", dir: ctx.asideDir, paths: [...ctx.report.aside] });
	}

	private async putAside(path: string, ctx: Ctx) {
		if (!ctx.asideDir) {
			const d = new Date(this.now());
			const pad = (n: number) => String(n).padStart(2, "0");
			ctx.asideDir = `${ASIDE}/${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
			ctx.report.asideDir = ctx.asideDir;
		}
		const to = await freePath(`${ctx.asideDir}/${path}`, (p) => this.fs.exists(p));
		await this.fs.move(path, to);
		await this.fs.pruneEmpty(dirOf(path));
		ctx.report.aside.push(path);
	}

	/** записать содержимое из пакета на место и обновить запись */
	private async place(path: string, staged: string, e: Entry): Promise<Rec> {
		if (keepsSnapshot(path)) await this.saveSnap(e.h, await this.fs.readText(staged));
		await this.fs.placeStaged(staged, path);
		const st = await this.fs.stat(path);
		return { k: "f", h: e.h, s: st?.size ?? e.s, m: st?.mtime ?? this.now(), vv: e.vv, pv: e.vv, ph: e.h };
	}

	private async writeText(path: string, text: string): Promise<{ h: string; s: number; m: number }> {
		await this.fs.writeText(path, text);
		const st = await this.fs.stat(path);
		const h = hasher();
		h.update(utf8(text));
		return { h: h.hex(), s: st?.size ?? 0, m: st?.mtime ?? this.now() };
	}

	private async applyEntry(e: Entry, staged: string | undefined, ctx: Ctx) {
		const idx = this.st.index;
		const report = ctx.report;
		const content = e.c ? staged : undefined;

		// переименование: местный файл со старого места — на новое
		if (e.from && e.k === "f") await this.applyRename(e, ctx);

		let path = e.p;
		let r = idx[path];
		// файл, переименованный здесь, а там правленый на старом месте — правка ложится на новое место
		if (e.k === "f" && r?.k === "t" && r.to && idx[r.to]?.k === "f" && compare(e.vv, r.vv) === "concurrent") {
			path = r.to;
			r = idx[path];
		}

		if (!r) {
			if (e.k === "t") {
				idx[path] = { k: "t", h: e.h, s: 0, m: e.m, vv: e.vv, pv: e.vv, ph: e.h };
				return;
			}
			if (await this.fs.exists(path)) {
				// файл есть, а в описи нет (только что появился) — сольётся при следующем обмене
				report.waiting.push(path);
				return;
			}
			if (!content) {
				report.waiting.push(path);
				return;
			}
			idx[path] = await this.place(path, content, e);
			report.added.push(path);
			return;
		}

		// первая сверка: ждали версию другого устройства — своя в «До сверки»
		if (r.y && e.k === "f") {
			if (r.h === e.h) {
				idx[path] = { ...r, vv: mergeVV(r.vv, e.vv), pv: e.vv, ph: e.h };
				delete idx[path].y;
				return;
			}
			if (!content) {
				report.waiting.push(path);
				return;
			}
			if (r.k === "f") await this.putAside(path, ctx);
			idx[path] = await this.place(path, content, e);
			idx[path].vv = mergeVV(r.vv, e.vv);
			report.updated.push(path);
			return;
		}

		const order = compare(e.vv, r.vv);
		if (order === "equal" || order === "lt") {
			if (!r.pv || !covers(r.pv, e.vv)) {
				r.pv = e.vv;
				r.ph = e.h;
			}
			if (order === "equal" && content && keepsSnapshot(path) && !(await this.hasSnap(e.h))) await this.saveSnap(e.h, await this.fs.readText(content));
			return;
		}

		if (order === "gt") {
			if (e.k === "t") {
				if (r.k === "f") {
					if (e.as) await this.putAside(path, ctx);
					else {
						await this.fs.trash(path);
						await this.fs.pruneEmpty(dirOf(path));
						if (!e.to) report.deleted.push(path);
					}
				}
				idx[path] = { k: "t", h: e.h, s: 0, m: e.m, vv: e.vv, pv: e.vv, ph: e.h, ...(e.to ? { to: e.to } : {}) };
				return;
			}
			if (r.k === "f" && r.h === e.h) {
				r.vv = e.vv;
				r.pv = e.vv;
				r.ph = e.h;
				if (content && keepsSnapshot(path)) await this.saveSnap(e.h, await this.fs.readText(content));
				return;
			}
			if (!content) {
				report.waiting.push(path);
				return;
			}
			const wasFile = r.k === "f";
			if (wasFile && e.as) await this.putAside(path, ctx);
			idx[path] = await this.place(path, content, e);
			(wasFile ? report.updated : report.added).push(path);
			return;
		}

		// правки шли одновременно
		if (e.k === "t" && r.k === "t") {
			r.vv = mergeVV(r.vv, e.vv);
			r.pv = e.vv;
			r.ph = e.h;
			return;
		}
		if (e.k === "t" && r.k === "f") {
			// правка против удаления — побеждает правка
			r.vv = mergeVV(r.vv, e.vv);
			this.bump(r);
			r.pv = e.vv;
			delete r.ph;
			report.kept.push(path);
			ctx.history.push({ type: "kept", path, deletedOn: ctx.peerName });
			return;
		}
		if (e.k === "f" && r.k === "t") {
			if (!content) {
				report.waiting.push(path);
				return;
			}
			const vv = mergeVV(r.vv, e.vv);
			idx[path] = await this.place(path, content, e);
			idx[path].vv = vv;
			report.added.push(path);
			return;
		}
		// оба поправили файл
		if (r.h === e.h) {
			r.vv = mergeVV(r.vv, e.vv);
			r.pv = e.vv;
			r.ph = e.h;
			return;
		}
		if (!content) {
			report.waiting.push(path);
			return;
		}
		await this.mergeBoth(path, r, e, content, ctx);
	}

	private async mergeBoth(path: string, r: Rec, e: Entry, staged: string, ctx: Ctx) {
		const report = ctx.report;
		const vv = mergeVV(r.vv, e.vv);
		const kind = fileKind(path);
		const textual = kind !== "binary";
		const mineLater = r.m >= e.m;
		const me = this.st.device.name || "этого устройства";
		const them = ctx.peerName;
		if (textual) {
			const local = await this.fs.readText(path);
			const incoming = await this.fs.readText(staged);
			const base = (r.ph && (await this.loadSnap(r.ph))) ?? (e.b && (await this.loadSnap(e.b))) ?? null;
			const later = mineLater ? local : incoming;
			const earlier = mineLater ? incoming : local;
			const res = mergeFile(path, base, later, earlier);
			if (res.kind === "merged") {
				if (keepsSnapshot(path)) await this.saveSnap(e.h, incoming);
				const w = await this.writeText(path, res.text);
				this.st.index[path] = { k: "f", h: w.h, s: w.s, m: w.m, vv, pv: e.vv, ph: e.h };
				this.bump(this.st.index[path]);
				report.merged.push(path);
				if (res.conflicts.length) {
					report.conflicts.push(path);
					ctx.history.push({ type: "lines", path, kept: mineLater ? me : them, other: mineLater ? them : me, conflicts: res.conflicts });
				}
				return;
			}
			if (kind === "whole" || kind === "text") {
				// целиком: позднее на месте, другое — в Историю (большое — копией рядом)
				const other = mineLater ? incoming : local;
				if (other.length <= 100_000) {
					if (!mineLater) {
						const w = await this.writeText(path, incoming);
						this.st.index[path] = { k: "f", h: w.h, s: w.s, m: w.m, vv, pv: e.vv, ph: e.h };
					} else Object.assign(r, { vv, pv: e.vv, ph: e.h });
					this.bump(this.st.index[path]);
					report.merged.push(path);
					report.conflicts.push(path);
					ctx.history.push({ type: "text", path, kept: mineLater ? me : them, other: mineLater ? them : me, text: other });
					return;
				}
			}
		}
		// целиком файлом: позднее на месте, другое — копией рядом «Имя (iPhone 11.12).pdf»
		const d = new Date(this.now());
		const stamp = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
		if (mineLater) {
			const copy = await freePath(copyName(path, `${them} ${stamp}`), (p) => this.fs.exists(p));
			await this.fs.placeStaged(staged, copy);
			Object.assign(r, { vv, pv: e.vv, ph: e.h });
			this.bump(r);
			report.copies.push(copy);
			ctx.history.push({ type: "copy", path, kept: me, other: them, copy });
		} else {
			const copy = await freePath(copyName(path, `${me} ${stamp}`), (p) => this.fs.exists(p));
			await this.fs.move(path, copy);
			this.st.index[path] = await this.place(path, staged, e);
			this.st.index[path].vv = vv;
			this.bump(this.st.index[path]);
			report.copies.push(copy);
			ctx.history.push({ type: "copy", path, kept: them, other: me, copy });
		}
		report.merged.push(path);
		report.conflicts.push(path);
	}

	/** переименование с другого устройства */
	private async applyRename(e: Entry, ctx: Ctx) {
		const idx = this.st.index;
		const from = e.from!;
		const src = idx[from];
		const dst = idx[e.p];
		if (dst?.k === "f") return; // новое имя уже занято (или переименовано так же) — правка ляжет на него
		if (src?.k === "f") {
			if (await this.fs.exists(e.p)) return;
			await this.fs.move(from, e.p);
			await this.fs.pruneEmpty(dirOf(from));
			const st = await this.fs.stat(e.p);
			idx[e.p] = { ...src, m: st?.mtime ?? src.m, s: st?.size ?? src.s };
			delete idx[e.p].from;
			delete idx[e.p].to;
			idx[from] = { k: "t", h: src.h, s: 0, m: this.now(), vv: src.vv, to: e.p, ...(src.pv ? { pv: src.pv } : {}), ...(src.ph ? { ph: src.ph } : {}) };
			ctx.report.renamed.push({ from, to: e.p });
			return;
		}
		// здесь этот файл переименовали по-другому
		if (src?.k === "t" && src.to && src.to !== e.p && idx[src.to]?.k === "f") {
			const mine = src.to;
			const theirsLater = (e.ra ?? 0) > (src.ra ?? 0);
			if (theirsLater) {
				if (await this.fs.exists(e.p)) return;
				await this.fs.move(mine, e.p);
				await this.fs.pruneEmpty(dirOf(mine));
				const st = await this.fs.stat(e.p);
				idx[e.p] = { ...idx[mine], m: st?.mtime ?? idx[mine].m };
				delete idx[e.p].from;
				delete idx[mine];
				src.to = e.p;
				ctx.report.renamed.push({ from: mine, to: e.p });
				ctx.history.push({ type: "renamed", path: e.p, other: mine });
			} else {
				// здешнее имя позже: правка ляжет на него, а там файл переедет сюда
				const theirName = e.p;
				e.p = mine;
				idx[mine].from = theirName;
				ctx.history.push({ type: "renamed", path: mine, other: theirName });
			}
		}
	}

	// ── «История слияний» ──

	private async writeHistory(items: HistoryItem[]) {
		const block = historyBlock(items, this.now());
		const exists = await this.fs.exists(HISTORY);
		const text = exists ? `${(await this.fs.readText(HISTORY)).replace(/\s*$/, "")}\n\n${block}` : `${HISTORY_INTRO}\n\n${block}`;
		await this.fs.writeText(HISTORY, text);
	}

	// ── снимки общих версий ──

	private async saveSnap(hash: string, text: string) {
		const p = this.snapPath(hash);
		if (!(await this.fs.exists(p))) await this.fs.writeText(p, text);
	}
	private async hasSnap(hash: string) {
		return this.fs.exists(this.snapPath(hash));
	}
	private async loadSnap(hash: string): Promise<string | null> {
		const p = this.snapPath(hash);
		return (await this.fs.exists(p)) ? this.fs.readText(p) : null;
	}
	private async gcSnaps() {
		const keep = new Set<string>();
		for (const [p, r] of Object.entries(this.st.index)) if (r.ph && keepsSnapshot(p)) keep.add(r.ph);
		for (const s of this.st.sent) for (const it of s.items) if (keepsSnapshot(it.p)) keep.add(it.h);
		for (const f of await this.fs.list(`${this.o.dir}/snap`)) if (!keep.has(f.slice(f.lastIndexOf("/") + 1))) await this.fs.remove(f);
	}
}

interface Ctx {
	o: Opened;
	report: Report;
	history: HistoryItem[];
	peerName: string;
	asideDir: string;
}

function concatParts(parts: Uint8Array[]): Uint8Array {
	let n = 0;
	for (const p of parts) n += p.length;
	const out = new Uint8Array(n);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
