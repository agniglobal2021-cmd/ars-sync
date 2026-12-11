// Fs ядра поверх Obsidian. Видимые файлы пишутся через Vault (Obsidian и Mappa узнают о правке),
// скрытые (`.diary`, `.obsidian`, служебные) — через адаптер. Большие файлы читаются кусками.

import { App, TFile, TFolder, normalizePath } from "obsidian";
import type { FileInfo, Fs } from "../core/fs";
import { isHidden } from "../core/paths";

/** до стольких байт файл читается и пишется целиком; больше — кусками, мимо памяти */
const WHOLE = 8 * 1024 * 1024;
/** больше этого входящий файл кладётся на место мимо Vault (Obsidian увидит его после перезапуска) */
const VIA_VAULT = 48 * 1024 * 1024;

type Adapter = App["vault"]["adapter"] & {
	appendBinary?: (path: string, data: ArrayBuffer) => Promise<void>;
	trashLocal?: (path: string) => Promise<void>;
};

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const strip = (p: string) => p.replace(/^\/+/, "");

export class VaultFs implements Fs {
	/** большие файлы, положенные мимо Obsidian */
	bigWrites: string[] = [];

	constructor(
		private app: App,
		/** какие скрытые папки в корне обходить (`.trash`, `.git` — никогда) */
		private walkHidden: (name: string) => boolean,
	) {}

	private get ad(): Adapter {
		return this.app.vault.adapter as Adapter;
	}

	private file(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? f : null;
	}

	async listFiles(): Promise<FileInfo[]> {
		const out: FileInfo[] = this.app.vault.getFiles().map((f) => ({ path: f.path, size: f.stat.size, mtime: f.stat.mtime }));
		// корень: на одних версиях адаптер понимает «/», на других «» — берём оба и склеиваем
		const root = { files: [] as string[], folders: [] as string[] };
		for (const r of ["/", ""]) {
			try {
				const l = await this.ad.list(r);
				root.files.push(...l.files);
				root.folders.push(...l.folders);
			} catch {
				/* этот вариант корня адаптер не понимает */
			}
		}
		root.files = [...new Set(root.files.map(strip))];
		root.folders = [...new Set(root.folders.map(strip))];
		const statInto = async (p: string) => {
			const st = await this.ad.stat(p);
			if (st?.type === "file") out.push({ path: p, size: st.size, mtime: st.mtime });
		};
		for (const f of root.files.map(strip)) if (f.startsWith(".")) await statInto(f);
		const walk = async (dir: string) => {
			const l = await this.ad.list(dir);
			for (const f of l.files) await statInto(strip(f));
			for (const d of l.folders) await walk(strip(d));
		};
		for (const d of root.folders.map(strip)) if (d.startsWith(".") && d !== ".trash" && d !== ".git" && this.walkHidden(d)) await walk(d);
		return out;
	}

	async list(dir: string): Promise<string[]> {
		if (!(await this.ad.exists(dir))) return [];
		return (await this.ad.list(dir)).files.map(strip);
	}

	async stat(path: string): Promise<FileInfo | null> {
		const st = await this.ad.stat(path);
		return st?.type === "file" ? { path, size: st.size, mtime: st.mtime } : null;
	}

	exists(path: string) {
		return this.ad.exists(path);
	}

	readText(path: string) {
		return this.ad.read(path);
	}

	async readBytes(path: string) {
		return new Uint8Array(await this.ad.readBinary(path));
	}

	async *readStream(path: string): AsyncIterable<Uint8Array> {
		const st = await this.ad.stat(path);
		if (!st || st.size <= WHOLE || isHidden(path)) {
			yield new Uint8Array(await this.ad.readBinary(path));
			return;
		}
		// большой файл — потоком через адрес ресурса (на iOS — capacitor://), в памяти только кусок
		let body: ReadableStream<Uint8Array> | null = null;
		try {
			const res = await fetch(this.ad.getResourcePath(path));
			if (res.ok) body = res.body;
		} catch {
			body = null;
		}
		if (!body) {
			yield new Uint8Array(await this.ad.readBinary(path));
			return;
		}
		const reader = body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value?.length) yield value;
		}
	}

	private async ensureDir(dir: string) {
		if (!dir) return;
		if (isHidden(dir)) {
			const parts = dir.split("/");
			for (let i = 1; i <= parts.length; i++) {
				const p = parts.slice(0, i).join("/");
				if (!(await this.ad.exists(p))) await this.ad.mkdir(p);
			}
			return;
		}
		const parts = dir.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const p = parts.slice(0, i).join("/");
			const f = this.app.vault.getAbstractFileByPath(p);
			if (f instanceof TFolder) continue;
			if (!f) {
				try {
					await this.app.vault.createFolder(p);
				} catch {
					/* уже есть на диске */
				}
			}
		}
	}

	private parent(path: string) {
		return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
	}

	async writeText(path: string, text: string) {
		path = normalizePath(path);
		if (isHidden(path)) {
			await this.ensureDir(this.parent(path));
			await this.ad.write(path, text);
			return;
		}
		const f = this.file(path);
		if (f) await this.app.vault.modify(f, text);
		else {
			await this.ensureDir(this.parent(path));
			try {
				await this.app.vault.create(path, text);
			} catch (err) {
				// файл уже на диске, но Obsidian его ещё не видит — пишем мимо указателя
				if (!(await this.ad.exists(path))) throw err;
				await this.ad.write(path, text);
			}
		}
	}

	async writeBytes(path: string, data: Uint8Array) {
		path = normalizePath(path);
		if (isHidden(path)) {
			await this.ensureDir(this.parent(path));
			await this.ad.writeBinary(path, ab(data));
			return;
		}
		const f = this.file(path);
		if (f) await this.app.vault.modifyBinary(f, ab(data));
		else {
			await this.ensureDir(this.parent(path));
			try {
				await this.app.vault.createBinary(path, ab(data));
			} catch (err) {
				if (!(await this.ad.exists(path))) throw err;
				await this.ad.writeBinary(path, ab(data));
			}
		}
	}

	async appendBytes(path: string, data: Uint8Array) {
		if (!(await this.ad.exists(path))) {
			await this.ensureDir(this.parent(path));
			await this.ad.writeBinary(path, ab(data));
			return;
		}
		if (this.ad.appendBinary) await this.ad.appendBinary(path, ab(data));
		else {
			// Obsidian старше 1.12.3: дописать через чтение целиком
			const old = new Uint8Array(await this.ad.readBinary(path));
			const all = new Uint8Array(old.length + data.length);
			all.set(old);
			all.set(data, old.length);
			await this.ad.writeBinary(path, ab(all));
		}
	}

	async placeStaged(staged: string, path: string) {
		path = normalizePath(path);
		const st = await this.ad.stat(staged);
		if (!isHidden(path) && (st?.size ?? 0) <= VIA_VAULT) {
			await this.writeBytes(path, new Uint8Array(await this.ad.readBinary(staged)));
			await this.ad.remove(staged);
			return;
		}
		await this.ensureDir(this.parent(path));
		if (await this.ad.exists(path)) await this.ad.remove(path);
		await this.ad.rename(staged, path);
		if (!isHidden(path)) this.bigWrites.push(path);
	}

	async move(from: string, to: string) {
		to = normalizePath(to);
		await this.ensureDir(this.parent(to));
		const f = this.file(from);
		if (f && !isHidden(to)) await this.app.vault.rename(f, to);
		else await this.ad.rename(from, to);
	}

	async trash(path: string) {
		const f = this.file(path);
		if (f) await this.app.fileManager.trashFile(f);
		else if (this.ad.trashLocal) await this.ad.trashLocal(path);
		else await this.ad.remove(path);
	}

	async remove(path: string) {
		if (await this.ad.exists(path)) await this.ad.remove(path);
	}

	async removeDir(path: string) {
		if (await this.ad.exists(path)) await this.ad.rmdir(path, true);
	}

	async pruneEmpty(dir: string) {
		while (dir) {
			if (isHidden(dir)) {
				if (!(await this.ad.exists(dir))) break;
				const l = await this.ad.list(dir);
				if (l.files.length || l.folders.length) break;
				await this.ad.rmdir(dir, false);
			} else {
				const f = this.app.vault.getAbstractFileByPath(dir);
				if (!(f instanceof TFolder) || f.children.length) break;
				await this.app.vault.delete(f);
			}
			dir = this.parent(dir);
		}
	}
}
