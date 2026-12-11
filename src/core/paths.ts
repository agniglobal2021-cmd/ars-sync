// Что ездит и что нет, какие файлы сливаются по строкам, имена служебных папок.

export const ROOT = "Ars Sync";
export const INBOX = `${ROOT}/Входящие`;
export const OUTBOX = `${ROOT}/Исходящие`;
export const ASIDE = `${ROOT}/До сверки`;
export const HISTORY = `${ROOT}/История слияний.md`;
export const PACKAGE_EXT = "arspack";
/** id плагина — его папка в настройках Obsidian */
export const PLUGIN_ID = "ars-sync";

export interface Rules {
	/** папка настроек Obsidian, обычно `.obsidian` */
	configDir: string;
	/** ездят ли настройки Obsidian */
	syncConfig: boolean;
}

const under = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");

/** ездит ли файл */
export function included(path: string, rules: Rules): boolean {
	if (!path || path.endsWith("/")) return false;
	if (under(path, INBOX) || under(path, OUTBOX) || under(path, ASIDE)) return false;
	const segs = path.split("/");
	const name = segs[segs.length - 1];
	if (segs.some((s) => s === ".trash" || s === ".git" || s === ".DS_Store")) return false;
	if (/^workspace.*\.json$/i.test(name)) return false;
	if (name.toLowerCase().endsWith("." + PACKAGE_EXT)) return false;
	if (segs[0] === rules.configDir) {
		if (!rules.syncConfig) return false;
		if (under(path, `${rules.configDir}/plugins/${PLUGIN_ID}`)) return false;
		if (under(path, `${rules.configDir}/plugins/obsidian-livesync`)) return false;
		return true;
	}
	return true;
}

/** скрытый путь: Obsidian его не видит, пишется мимо его указателя */
export const isHidden = (path: string): boolean => path.split("/").some((s) => s.startsWith("."));

export type FileKind = "text" | "svg" | "whole" | "binary";

/** как сливать: text — по строкам; svg — по штрихам, если это лист Mappa; whole — текст целиком; binary — файл целиком */
export function fileKind(path: string): FileKind {
	const ext = extOf(path);
	if (["md", "markdown", "txt", "base", "css", "csv"].includes(ext)) return "text";
	if (ext === "svg") return "svg";
	if (["json", "canvas"].includes(ext)) return "whole";
	return "binary";
}

/** хранить ли текст общей версии (базы) — только у того, что сливается */
export const keepsSnapshot = (path: string): boolean => {
	const k = fileKind(path);
	return k === "text" || k === "svg";
};

export function extOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** «Имя (iPhone 11.12).pdf» рядом с файлом */
export function copyName(path: string, label: string): string {
	const dir = dirOf(path);
	const name = path.slice(dir ? dir.length + 1 : 0);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	return `${dir ? dir + "/" : ""}${stem} (${label})${ext}`;
}

/** занято — «… 2», «… 3» */
export async function freePath(path: string, exists: (p: string) => Promise<boolean>): Promise<string> {
	if (!(await exists(path))) return path;
	const dir = dirOf(path);
	const name = path.slice(dir ? dir.length + 1 : 0);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let i = 2; ; i++) {
		const p = `${dir ? dir + "/" : ""}${stem} ${i}${ext}`;
		if (!(await exists(p))) return p;
	}
}

/** ссылка на файл для «Истории слияний» */
export function linkTo(path: string): string {
	const target = path.toLowerCase().endsWith(".md") ? path.slice(0, -3) : path;
	return `[[${target}]]`;
}
