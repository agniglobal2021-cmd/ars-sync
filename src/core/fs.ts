// Файлы хранилища для ядра. В Obsidian — src/obsidian/vaultfs.ts, в тестах — MemFs (в памяти, со своими часами).

import { utf8, fromUtf8, concat } from "./bytes";

export interface FileInfo {
	path: string;
	size: number;
	mtime: number;
}

export interface Fs {
	/** все файлы хранилища, со скрытыми папками; что ездит, решает ядро */
	listFiles(): Promise<FileInfo[]>;
	/** файлы прямо в папке (служебные) */
	list(dir: string): Promise<string[]>;
	stat(path: string): Promise<FileInfo | null>;
	exists(path: string): Promise<boolean>;
	readText(path: string): Promise<string>;
	readBytes(path: string): Promise<Uint8Array>;
	/** кусками — большие файлы не держатся в памяти целиком */
	readStream(path: string): AsyncIterable<Uint8Array>;
	writeText(path: string, text: string): Promise<void>;
	writeBytes(path: string, data: Uint8Array): Promise<void>;
	/** дописать в конец (служебные файлы: пакет, временные) */
	appendBytes(path: string, data: Uint8Array): Promise<void>;
	/** временный файл из служебной папки — на место в хранилище (поверх старого) */
	placeStaged(staged: string, path: string): Promise<void>;
	/** переименовать или переложить, папки создаются сами */
	move(from: string, to: string): Promise<void>;
	/** удалить по настройке Obsidian «Удалённые файлы» */
	trash(path: string): Promise<void>;
	/** служебное: стереть файл насовсем */
	remove(path: string): Promise<void>;
	/** служебное: стереть папку со всем содержимым */
	removeDir(path: string): Promise<void>;
	/** убрать опустевшие папки вверх от этой */
	pruneEmpty(dir: string): Promise<void>;
}

const CHUNK = 1 << 20;

/** хранилище в памяти: для тестов и стенда */
export class MemFs implements Fs {
	files = new Map<string, { data: Uint8Array; mtime: number }>();
	trashed: string[] = [];
	constructor(public now: () => number = () => Date.now()) {}

	set(path: string, text: string | Uint8Array, mtime = this.now()) {
		this.files.set(path, { data: typeof text === "string" ? utf8(text) : text, mtime });
	}
	text(path: string): string | undefined {
		const f = this.files.get(path);
		return f ? fromUtf8(f.data) : undefined;
	}

	async listFiles(): Promise<FileInfo[]> {
		return [...this.files].map(([path, f]) => ({ path, size: f.data.length, mtime: f.mtime }));
	}
	async list(dir: string): Promise<string[]> {
		const pre = dir + "/";
		return [...this.files.keys()].filter((p) => p.startsWith(pre) && !p.slice(pre.length).includes("/"));
	}
	async stat(path: string) {
		const f = this.files.get(path);
		return f ? { path, size: f.data.length, mtime: f.mtime } : null;
	}
	async exists(path: string) {
		return this.files.has(path) || [...this.files.keys()].some((p) => p.startsWith(path + "/"));
	}
	async readText(path: string) {
		return fromUtf8(await this.readBytes(path));
	}
	async readBytes(path: string) {
		const f = this.files.get(path);
		if (!f) throw new Error(`нет файла ${path}`);
		return f.data.slice();
	}
	async *readStream(path: string) {
		const data = await this.readBytes(path);
		for (let i = 0; i < data.length; i += CHUNK) yield data.subarray(i, i + CHUNK);
		if (!data.length) yield new Uint8Array(0);
	}
	async writeText(path: string, text: string) {
		this.set(path, text);
	}
	async writeBytes(path: string, data: Uint8Array) {
		this.set(path, data.slice());
	}
	async appendBytes(path: string, data: Uint8Array) {
		const f = this.files.get(path);
		this.set(path, f ? concat([f.data, data]) : data.slice());
	}
	async placeStaged(staged: string, path: string) {
		const f = this.files.get(staged);
		if (!f) throw new Error(`нет файла ${staged}`);
		this.files.delete(staged);
		this.set(path, f.data);
	}
	async move(from: string, to: string) {
		const f = this.files.get(from);
		if (!f) throw new Error(`нет файла ${from}`);
		if (this.files.has(to)) throw new Error(`занято ${to}`);
		this.files.delete(from);
		this.files.set(to, { data: f.data, mtime: this.now() });
	}
	async trash(path: string) {
		this.files.delete(path);
		this.trashed.push(path);
	}
	async remove(path: string) {
		this.files.delete(path);
	}
	async removeDir(path: string) {
		for (const p of [...this.files.keys()]) if (p.startsWith(path + "/")) this.files.delete(p);
	}
	async pruneEmpty() {
		/* папок как таковых нет */
	}
}
