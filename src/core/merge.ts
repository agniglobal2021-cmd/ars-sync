// Слияние одного файла, правленого на двух устройствах. Текст — по строкам (merge3 из Mappa),
// лист Mappa — по штрихам (mergeSheets), остальное — целиком: позднее на месте, другое не теряется.

import { matchLines, merge3, MergeConflict } from "./merge3";
import { mergeSheets, newSheet, parseSheet, serializeSheet } from "./sheet";
import { fileKind } from "./paths";

/** метка карты Mappa, с версией формата или без: `%% карта %%` — v1, `%% карта · v2 %%` — вторая */
const MARKER_RE = /^[ \t]{0,3}%%[ \t]*(карта|схема|доска)(?:[ \t]*·?[ \t]*v(\d{1,3}))?[ \t]*%%[ \t]*$/imu;
const MARKER_ALL = new RegExp(MARKER_RE.source, "gimu");

/** в тексте карта Mappa формата новее v1 — по строкам такую не сливаем */
export function newerMapFormat(text: string): boolean {
	for (const m of text.matchAll(MARKER_ALL)) if (m[2] && Number(m[2]) > 1) return true;
	return false;
}

export const splitLines = (text: string): string[] => text.split("\n");

/** два текста без общей основы (ежедневная заметка из шаблона на обоих): общие строки — один раз, всё остальное — целиком */
export function unionText(a: string, b: string): string {
	const la = splitLines(a);
	const lb = splitLines(b);
	const match = matchLines(la, lb);
	const base = la.filter((_, i) => match[i] >= 0);
	return merge3(base, la, lb).lines.join("\n");
}

export type FileMerge =
	/** слито: текст результата, спорные строки (осталась первая сторона — `later`) */
	| { kind: "merged"; text: string; conflicts: MergeConflict[]; how: "lines" | "union" | "strokes" }
	/** не сливается: остаётся `later`, другое — копией или в Историю */
	| { kind: "whole" };

/**
 * later — версия, поправленная позже (на месте останется она), earlier — другая.
 * base — общая версия, если известна.
 */
export function mergeFile(path: string, base: string | null, later: string, earlier: string): FileMerge {
	const kind = fileKind(path);
	if (kind === "text") {
		if (newerMapFormat(later) || newerMapFormat(earlier) || (base !== null && newerMapFormat(base))) return { kind: "whole" };
		if (base === null) return { kind: "merged", text: unionText(later, earlier), conflicts: [], how: "union" };
		const r = merge3(splitLines(base), splitLines(later), splitLines(earlier));
		return { kind: "merged", text: r.lines.join("\n"), conflicts: r.conflicts, how: "lines" };
	}
	if (kind === "svg") {
		const l = parseSheet(later);
		const e = parseSheet(earlier);
		if (!l || !e) return { kind: "whole" };
		const b = (base !== null && parseSheet(base)) || newSheet(Math.min(l.w, e.w), Math.min(l.h, e.h));
		return { kind: "merged", text: serializeSheet(mergeSheets(b, l, e)), conflicts: [], how: "strokes" };
	}
	return { kind: "whole" };
}
