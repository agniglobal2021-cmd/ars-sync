// Obsidian для стенда: настоящий main.ts Ars Sync работает на этих классах. Хранилище — в памяти страницы,
// у каждой страницы своё («устройство»). Поведение — как у Obsidian 1.12+: Vault, адаптер со скрытыми папками,
// appendBinary, корзина, SecretStorage, localStorage хранилища, окна, настройки, лента.

// ── помощники DOM, которые Obsidian добавляет всем элементам ──

type DomInfo = string | { cls?: string | string[]; text?: string; attr?: Record<string, string>; type?: string; value?: string; placeholder?: string };
function applyInfo(el: HTMLElement, o?: DomInfo) {
	if (!o) return;
	if (typeof o === "string") {
		el.className = o;
		return;
	}
	if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
	if (o.text !== undefined) el.textContent = o.text;
	if (o.attr) for (const [k, v] of Object.entries(o.attr)) el.setAttribute(k, v);
	if (o.type !== undefined) el.setAttribute("type", o.type);
	if (o.value !== undefined) (el as HTMLInputElement).value = o.value;
	if (o.placeholder !== undefined) el.setAttribute("placeholder", o.placeholder);
}
const P = HTMLElement.prototype as unknown as Record<string, unknown>;
P.addClass = function (this: HTMLElement, ...c: string[]) {
	this.classList.add(...c);
};
P.removeClass = function (this: HTMLElement, ...c: string[]) {
	this.classList.remove(...c);
};
P.empty = function (this: HTMLElement) {
	while (this.firstChild) this.removeChild(this.firstChild);
};
P.setText = function (this: HTMLElement, t: string) {
	this.textContent = t;
};
P.appendText = function (this: HTMLElement, t: string) {
	this.appendChild(document.createTextNode(t));
};
P.createEl = function (this: HTMLElement, tag: string, o?: DomInfo, cb?: (e: HTMLElement) => void) {
	const e = document.createElement(tag);
	applyInfo(e, o);
	this.appendChild(e);
	cb?.(e);
	return e;
};
P.createDiv = function (this: HTMLElement, o?: DomInfo) {
	return (this as unknown as { createEl: (t: string, o?: DomInfo) => HTMLElement }).createEl("div", o);
};
P.createSpan = function (this: HTMLElement, o?: DomInfo) {
	return (this as unknown as { createEl: (t: string, o?: DomInfo) => HTMLElement }).createEl("span", o);
};
const createDivG = (o?: DomInfo) => {
	const e = document.createElement("div");
	applyInfo(e, o);
	return e;
};

declare global {
	interface Window {
		notices: string[];
		consoleErrors: string[];
		shared: File | null;
		shareCalls: number;
	}
}
window.notices = [];
window.consoleErrors = [];
window.shared = null;
window.shareCalls = 0;

// ── события ──

export interface EventRef {
	name: string;
	fn: (...a: unknown[]) => unknown;
}
export class Events {
	private handlers: EventRef[] = [];
	on(name: string, fn: (...a: never[]) => unknown): EventRef {
		const r = { name, fn: fn as (...a: unknown[]) => unknown };
		this.handlers.push(r);
		return r;
	}
	trigger(name: string, ...args: unknown[]) {
		for (const h of this.handlers) if (h.name === name) h.fn(...args);
	}
}

// ── файлы ──

export function normalizePath(p: string) {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "") || "/";
}

export abstract class TAbstractFile {
	vault!: Vault;
	path = "";
	name = "";
	parent: TFolder | null = null;
}
export class TFile extends TAbstractFile {
	stat = { ctime: 0, mtime: 0, size: 0 };
	basename = "";
	extension = "";
}
export class TFolder extends TAbstractFile {
	children: TAbstractFile[] = [];
	isRoot() {
		return this.path === "/";
	}
}

interface Stored {
	data: Uint8Array;
	mtime: number;
}

const hidden = (p: string) => p.split("/").some((s) => s.startsWith("."));
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
let clock = Date.now();
const tick = () => (clock += 1000);

/** диск устройства */
class Disk {
	files = new Map<string, Stored>();
	dirs = new Set<string>();
	mkdirs(dir: string) {
		const parts = dir.split("/").filter(Boolean);
		for (let i = 1; i <= parts.length; i++) this.dirs.add(parts.slice(0, i).join("/"));
	}
	put(path: string, data: Uint8Array) {
		this.mkdirs(parentOf(path));
		this.files.set(path, { data, mtime: tick() });
	}
}

const enc = new TextEncoder();
const dec = new TextDecoder();

class Adapter {
	constructor(private disk: Disk) {}
	async list(dir: string) {
		const d = normalizePath(dir);
		const pre = d === "/" ? "" : d + "/";
		const files: string[] = [];
		const folders = new Set<string>();
		for (const p of this.disk.files.keys()) if (p.startsWith(pre) && !p.slice(pre.length).includes("/")) files.push(p);
		for (const p of this.disk.dirs) if (p.startsWith(pre) && p !== d && !p.slice(pre.length).includes("/")) folders.add(p);
		return { files, folders: [...folders] };
	}
	async stat(path: string) {
		const f = this.disk.files.get(normalizePath(path));
		if (f) return { type: "file" as const, size: f.data.length, mtime: f.mtime, ctime: f.mtime };
		if (this.disk.dirs.has(normalizePath(path))) return { type: "folder" as const, size: 0, mtime: 0, ctime: 0 };
		return null;
	}
	async exists(path: string) {
		const p = normalizePath(path);
		return this.disk.files.has(p) || this.disk.dirs.has(p);
	}
	async read(path: string) {
		return dec.decode(await this.readBinaryU8(path));
	}
	private async readBinaryU8(path: string) {
		const f = this.disk.files.get(normalizePath(path));
		if (!f) throw new Error(`ENOENT ${path}`);
		return f.data;
	}
	async readBinary(path: string) {
		const d = await this.readBinaryU8(path);
		return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
	}
	async write(path: string, text: string) {
		this.disk.put(normalizePath(path), enc.encode(text));
	}
	async writeBinary(path: string, data: ArrayBuffer) {
		this.disk.put(normalizePath(path), new Uint8Array(data.slice(0)));
	}
	async appendBinary(path: string, data: ArrayBuffer) {
		const p = normalizePath(path);
		const old = this.disk.files.get(p)?.data ?? new Uint8Array(0);
		const all = new Uint8Array(old.length + data.byteLength);
		all.set(old);
		all.set(new Uint8Array(data), old.length);
		this.disk.put(p, all);
	}
	async mkdir(path: string) {
		this.disk.mkdirs(normalizePath(path));
	}
	async rename(from: string, to: string) {
		const f = this.disk.files.get(normalizePath(from));
		if (!f) throw new Error(`ENOENT ${from}`);
		this.disk.files.delete(normalizePath(from));
		this.disk.put(normalizePath(to), f.data);
	}
	async remove(path: string) {
		this.disk.files.delete(normalizePath(path));
	}
	async rmdir(path: string, recursive: boolean) {
		const p = normalizePath(path);
		if (recursive) {
			for (const k of [...this.disk.files.keys()]) if (k.startsWith(p + "/")) this.disk.files.delete(k);
			for (const k of [...this.disk.dirs]) if (k.startsWith(p + "/")) this.disk.dirs.delete(k);
		}
		this.disk.dirs.delete(p);
	}
	async trashLocal(path: string) {
		await this.rename(path, ".trash/" + normalizePath(path).split("/").pop());
	}
	getResourcePath(path: string) {
		const f = this.disk.files.get(normalizePath(path));
		return f ? URL.createObjectURL(new Blob([f.data as BlobPart])) : "";
	}
}

export class Vault extends Events {
	configDir = ".obsidian";
	disk = new Disk();
	adapter = new Adapter(this.disk);
	constructor(private vaultName: string) {
		super();
	}
	getName() {
		return this.vaultName;
	}
	private fileObj(path: string): TFile {
		const f = new TFile();
		const s = this.disk.files.get(path)!;
		f.vault = this;
		f.path = path;
		f.name = path.split("/").pop()!;
		const dot = f.name.lastIndexOf(".");
		f.basename = dot > 0 ? f.name.slice(0, dot) : f.name;
		f.extension = dot > 0 ? f.name.slice(dot + 1) : "";
		f.stat = { ctime: s.mtime, mtime: s.mtime, size: s.data.length };
		return f;
	}
	getFiles(): TFile[] {
		return [...this.disk.files.keys()].filter((p) => !hidden(p)).map((p) => this.fileObj(p));
	}
	getAbstractFileByPath(path: string): TAbstractFile | null {
		const p = normalizePath(path);
		if (hidden(p)) return null;
		if (this.disk.files.has(p)) return this.fileObj(p);
		if (this.disk.dirs.has(p)) {
			const f = new TFolder();
			f.path = p;
			f.name = p.split("/").pop()!;
			f.children = [...this.disk.files.keys(), ...this.disk.dirs].filter((k) => parentOf(k) === p).map((k) => ({ path: k }) as TAbstractFile);
			return f;
		}
		return null;
	}
	async createFolder(path: string) {
		if (this.disk.dirs.has(normalizePath(path))) throw new Error("Folder already exists.");
		this.disk.mkdirs(normalizePath(path));
	}
	async create(path: string, text: string) {
		if (this.disk.files.has(path)) throw new Error("File already exists.");
		this.disk.put(path, enc.encode(text));
		const f = this.fileObj(path);
		this.trigger("create", f);
		return f;
	}
	async createBinary(path: string, data: ArrayBuffer) {
		if (this.disk.files.has(path)) throw new Error("File already exists.");
		this.disk.put(path, new Uint8Array(data.slice(0)));
		return this.fileObj(path);
	}
	async modify(f: TFile, text: string) {
		this.disk.put(f.path, enc.encode(text));
		this.trigger("modify", this.fileObj(f.path));
	}
	async modifyBinary(f: TFile, data: ArrayBuffer) {
		this.disk.put(f.path, new Uint8Array(data.slice(0)));
	}
	async rename(f: TFile, to: string) {
		const old = f.path;
		await this.adapter.rename(old, to);
		this.trigger("rename", this.fileObj(to), old);
	}
	async delete(f: TAbstractFile) {
		if (f instanceof TFolder) this.disk.dirs.delete(f.path);
		else this.disk.files.delete(f.path);
	}
	/** стенд: положить файл (как правка пальцем) */
	seed(path: string, data: string | Uint8Array) {
		this.disk.put(path, typeof data === "string" ? enc.encode(data) : data);
	}
	text(path: string) {
		const f = this.disk.files.get(path);
		return f ? dec.decode(f.data) : null;
	}
}

class FileManager {
	trashed: string[] = [];
	constructor(private vault: Vault) {}
	async trashFile(f: TAbstractFile) {
		this.trashed.push(f.path);
		await this.vault.adapter.rename(f.path, ".trash/" + f.path.split("/").pop());
		return true;
	}
}

class Workspace extends Events {
	opened: string[] = [];
	onLayoutReady(cb: () => void) {
		setTimeout(cb, 0);
	}
	getLeaf() {
		return { openFile: async (f: TFile) => void this.opened.push(f.path) };
	}
}

class SecretStorage {
	m = new Map<string, string>();
	getSecret(id: string) {
		return this.m.get(id) ?? null;
	}
	setSecret(id: string, s: string) {
		this.m.set(id, s);
	}
	listSecrets() {
		return [...this.m.keys()];
	}
}

export class App {
	vault: Vault;
	fileManager: FileManager;
	workspace = new Workspace();
	secretStorage = new SecretStorage();
	plugins = { enabledPlugins: new Set<string>() };
	constructor(name: string) {
		this.vault = new Vault(name);
		this.fileManager = new FileManager(this.vault);
	}
	loadLocalStorage(k: string) {
		const v = localStorage.getItem("vault:" + k);
		return v === null ? null : JSON.parse(v);
	}
	saveLocalStorage(k: string, v: unknown) {
		if (v === null || v === undefined) localStorage.removeItem("vault:" + k);
		else localStorage.setItem("vault:" + k, JSON.stringify(v));
	}
}

export const Platform = { isMobile: true, isPhone: false, isTablet: true, isIosApp: true, isDesktop: false };

// ── плагин, окна, настройки ──

export interface PluginManifest {
	id: string;
	name: string;
	version: string;
	dir?: string;
}

export class Plugin {
	commands = new Map<string, () => void>();
	protocol = new Map<string, () => void>();
	settingTab: PluginSettingTab | null = null;
	data: unknown = null;
	constructor(
		public app: App,
		public manifest: PluginManifest,
	) {}
	async loadData() {
		return this.data;
	}
	async saveData(d: unknown) {
		this.data = JSON.parse(JSON.stringify(d));
	}
	addRibbonIcon(icon: string, title: string, cb: () => void) {
		const b = document.getElementById("ribbon")!.createEl("button", { cls: "ribbon-icon", attr: { "aria-label": title, "data-icon": icon }, text: title });
		b.addEventListener("click", cb);
		return b;
	}
	addCommand(c: { id: string; name: string; callback: () => void }) {
		this.commands.set(c.id, c.callback);
	}
	registerObsidianProtocolHandler(a: string, h: () => void) {
		this.protocol.set(a, h);
	}
	addSettingTab(t: PluginSettingTab) {
		this.settingTab = t;
	}
	registerEvent(_r: EventRef) {}
}

export class Modal {
	containerEl: HTMLElement;
	modalEl: HTMLElement;
	titleEl: HTMLElement;
	contentEl: HTMLElement;
	constructor(public app: App) {
		this.containerEl = createDivG("modal-container mod-dim");
		this.containerEl.createDiv("modal-bg");
		this.modalEl = this.containerEl.createDiv("modal");
		const close = this.modalEl.createDiv("modal-close-button");
		close.addEventListener("click", () => this.close());
		this.titleEl = this.modalEl.createDiv("modal-title");
		this.contentEl = this.modalEl.createDiv("modal-content");
	}
	open() {
		if (this.containerEl.parentNode) return;
		document.body.appendChild(this.containerEl);
		this.onOpen();
	}
	close() {
		if (!this.containerEl.parentNode) return;
		this.containerEl.remove();
		this.onClose();
	}
	onOpen() {}
	onClose() {}
}

export class Notice {
	constructor(msg: string | DocumentFragment, _t?: number) {
		window.notices.push(typeof msg === "string" ? msg : (msg.textContent ?? ""));
	}
}

export class PluginSettingTab {
	containerEl = createDivG("vertical-tab-content");
	constructor(
		public app: App,
		public plugin: Plugin,
	) {}
	display() {}
}

class ButtonComponent {
	constructor(public buttonEl: HTMLButtonElement) {}
	setButtonText(t: string) {
		this.buttonEl.textContent = t;
		return this;
	}
	setCta() {
		this.buttonEl.classList.add("mod-cta");
		return this;
	}
	setWarning() {
		this.buttonEl.classList.add("mod-warning");
		return this;
	}
	onClick(fn: () => unknown) {
		this.buttonEl.addEventListener("click", () => void fn());
		return this;
	}
}

export class Setting {
	settingEl: HTMLElement;
	private info: HTMLElement;
	private control: HTMLElement;
	constructor(container: HTMLElement) {
		this.settingEl = container.createDiv("setting-item");
		this.info = this.settingEl.createDiv("setting-item-info");
		this.control = this.settingEl.createDiv("setting-item-control");
	}
	setName(n: string) {
		this.info.createDiv({ cls: "setting-item-name", text: n });
		return this;
	}
	setDesc(d: string) {
		this.info.createDiv({ cls: "setting-item-description", text: d });
		return this;
	}
	addText(cb: (t: { setValue(v: string): unknown; onChange(fn: (v: string) => unknown): unknown }) => void) {
		const input = this.control.createEl("input", { type: "text" }) as HTMLInputElement;
		const t = {
			setValue: (v: string) => ((input.value = v), t),
			onChange: (fn: (v: string) => unknown) => (input.addEventListener("input", () => void fn(input.value)), t),
		};
		cb(t);
		return this;
	}
	addToggle(cb: (t: { setValue(v: boolean): unknown; onChange(fn: (v: boolean) => unknown): unknown }) => void) {
		const input = this.control.createEl("input", { type: "checkbox", cls: "checkbox-container" }) as HTMLInputElement;
		const t = {
			setValue: (v: boolean) => ((input.checked = v), t),
			onChange: (fn: (v: boolean) => unknown) => (input.addEventListener("change", () => void fn(input.checked)), t),
		};
		cb(t);
		return this;
	}
	addButton(cb: (b: ButtonComponent) => void) {
		cb(new ButtonComponent(this.control.createEl("button") as HTMLButtonElement));
		return this;
	}
}

// «Поделиться» iOS: стенд забирает файл
(navigator as unknown as { share: (d: ShareData) => Promise<void> }).share = async (d: ShareData) => {
	window.shareCalls++;
	window.shared = d.files?.[0] ?? null;
};
(navigator as unknown as { canShare: (d: ShareData) => boolean }).canShare = () => true;
