// Куда пишется пакет и откуда читается: файл в «Ars Sync/Исходящие», выбранный в «Файлах» файл, «Входящие».

import type { App } from "obsidian";
import type { Sink, Source } from "../core/package";
import { bytesSource } from "../core/package";

/** держать пакет ещё и в памяти (для «Поделиться»), пока он не больше этого */
const SHARE_LIMIT = 64 * 1024 * 1024;
/** писать на диск порциями */
const FLUSH = 4 * 1024 * 1024;

type Adapter = App["vault"]["adapter"] & { appendBinary?: (path: string, data: ArrayBuffer) => Promise<void> };

export class OutboxSink implements Sink {
	private pending: Uint8Array[] = [];
	private pendingSize = 0;
	private kept: Uint8Array[] | null = [];
	size = 0;
	private started = false;

	constructor(
		private adapter: Adapter,
		public path: string,
	) {}

	async write(b: Uint8Array) {
		const copy = b.slice();
		this.pending.push(copy);
		this.pendingSize += copy.length;
		this.size += copy.length;
		if (this.kept) {
			this.kept.push(copy);
			if (this.size > SHARE_LIMIT) this.kept = null;
		}
		if (this.pendingSize >= FLUSH) await this.flush();
	}

	private async flush() {
		if (!this.pending.length && this.started) return;
		const all = new Uint8Array(this.pendingSize);
		let at = 0;
		for (const p of this.pending) {
			all.set(p, at);
			at += p.length;
		}
		this.pending = [];
		this.pendingSize = 0;
		const buf = all.buffer;
		if (!this.started) {
			this.started = true;
			await this.adapter.writeBinary(this.path, buf);
		} else if (this.adapter.appendBinary) await this.adapter.appendBinary(this.path, buf);
		else {
			const old = new Uint8Array(await this.adapter.readBinary(this.path));
			const joined = new Uint8Array(old.length + all.length);
			joined.set(old);
			joined.set(all, old.length);
			await this.adapter.writeBinary(this.path, joined.buffer);
		}
	}

	async close() {
		await this.flush();
	}

	/** файл для «Поделиться» (null — пакет слишком большой, только через «Файлы») */
	file(name: string): File | null {
		return this.kept ? new File(this.kept as BlobPart[], name, { type: "application/octet-stream" }) : null;
	}
}

export const blobSource = (blob: Blob): Source => ({
	size: blob.size,
	read: async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()),
});

/** пакет из папки хранилища */
export async function vaultSource(app: App, path: string): Promise<Source> {
	const ad = app.vault.adapter;
	const st = await ad.stat(path);
	if ((st?.size ?? 0) <= SHARE_LIMIT) return bytesSource(new Uint8Array(await ad.readBinary(path)));
	try {
		const res = await fetch(ad.getResourcePath(path));
		if (res.ok) return blobSource(await res.blob());
	} catch {
		/* ниже — целиком */
	}
	return bytesSource(new Uint8Array(await ad.readBinary(path)));
}

export function packageName(now = new Date()): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `Ars Sync ${p(now.getDate())}.${p(now.getMonth() + 1)} ${p(now.getHours())}-${p(now.getMinutes())}.arspack`;
}

export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} Б`;
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
	return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
}
