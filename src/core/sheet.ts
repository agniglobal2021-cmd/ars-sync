// Взято из Mappa (ars-mappa, src/core/sheet.ts): рукописные листы Ars Sync сливает по штрихам тем же кодом (mergeSheets).
// Рукописный лист (0.11): рисунок Apple Pencil в обычном SVG-файле хранилища.
// Файл читается и без плагина: каждый штрих — линия `<path>` постоянной толщины цвета пигмента
// (для тёмной темы системы — свой цвет). Mappa хранит в штрихе и силу нажатия (`data-p`) и рисует
// его переменной толщины, пигментами темы. Модуль не знает про Obsidian и DOM: текст файла ↔ лист.

import { TONES, Tone } from "./deco";

/** чем нарисован штрих */
export type SheetTool = "pen" | "marker";
/** пигмент: чернила темы или один из восьми цветов Mappa */
export type Pigment = "ink" | Tone;

export interface Stroke {
	/** короткий id: по нему сливаются правки с другого устройства */
	readonly id: string;
	readonly tool: SheetTool;
	readonly pigment: Pigment;
	/** толщина в точках листа (у пера — при среднем нажатии) */
	readonly size: number;
	/** точки подряд: x, y, нажатие 0…1 — тройками */
	readonly pts: readonly number[];
}

export interface Sheet {
	/** размер листа в точках */
	w: number;
	h: number;
	strokes: Stroke[];
	/** чужое содержимое файла (если SVG поправили в другой программе) — сохраняется как было */
	extra: string[];
}

export const SHEET_MARK = 'data-mappa="лист"';
export const SHEET_VERSION = 1;
export const SHEET_W = 1200;
export const SHEET_H = 800;
/** больше этого лист не растёт */
export const SHEET_MAX = 4800;

export const PIGMENTS: { id: Pigment; name: string }[] = [{ id: "ink", name: "чернила" }, ...TONES.map((t) => ({ id: t.id as Pigment, name: t.name }))];

/** цвет пигмента в самом файле — для просмотра без плагина: светлая тема и тёмная */
const FILE_COLORS: Record<Pigment, [string, string]> = {
	ink: ["#2b2219", "#e8dcc4"],
	red: ["#8a2a1a", "#cf6a52"],
	orange: ["#8f4512", "#e08a52"],
	ochre: ["#7a5410", "#e0b45a"],
	green: ["#2f5a4c", "#8fc1a8"],
	blue: ["#2c3f78", "#9db0e8"],
	purple: ["#5f2b5a", "#cf9fc7"],
	brown: ["#4a3626", "#d9c7a5"],
	gray: ["#4b4642", "#b8afa8"],
};

/** толщины перьев: «тонко», «средне», «толсто»; у маркера — шире */
export const SIZES: Record<SheetTool, number[]> = { pen: [2.2, 3.6, 6.5], marker: [12, 20, 32] };

export function newSheet(w = SHEET_W, h = SHEET_H): Sheet {
	return { w, h, strokes: [], extra: [] };
}

export function isPigment(v: string): v is Pigment {
	return v === "ink" || TONES.some((t) => t.id === v);
}

/** новый id штриха: шесть знаков, на листе не повторяется */
export function strokeId(taken?: { has(id: string): boolean }): string {
	for (;;) {
		const id = Math.floor(Math.random() * 36 ** 6)
			.toString(36)
			.padStart(6, "0");
		if (!taken?.has(id)) return id;
	}
}

// ── файл ↔ лист ──

/** этот SVG — лист Mappa (по метке в начале файла) */
export function isSheetText(text: string): boolean {
	const head = text.slice(0, 600);
	return /<svg\b/.test(head) && head.includes(SHEET_MARK);
}

const attr = (tag: string, name: string): string | null => {
	const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
	return m ? m[1] : null;
};

/** точки из `d`: «M x y L x y x y…» — все числа подряд парами */
function pointsOfPath(d: string): number[] {
	const nums = d.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [];
	return nums.map(Number);
}

/** текст файла → лист; null — это не лист Mappa */
export function parseSheet(text: string): Sheet | null {
	if (!isSheetText(text)) return null;
	const root = /<svg\b[^>]*>/.exec(text);
	if (!root) return null;
	const num = (v: string | null, d: number) => {
		const n = v === null ? NaN : parseFloat(v);
		return isFinite(n) && n > 0 ? n : d;
	};
	const vb = (attr(root[0], "viewBox") ?? "").split(/[\s,]+/).map(Number);
	const sheet = newSheet(num(attr(root[0], "width"), vb[2] || SHEET_W), num(attr(root[0], "height"), vb[3] || SHEET_H));
	const body = text.slice(root.index + root[0].length, text.lastIndexOf("</svg>") >= 0 ? text.lastIndexOf("</svg>") : undefined);
	const seen = new Set<string>();
	// стили файла — свои, пишутся заново; всё остальное, что не штрих Mappa, — как было
	const rest = body.replace(/<style\b[\s\S]*?<\/style>/g, "");
	const re = /<path\b[^>]*?\/>|<path\b[\s\S]*?<\/path>/g;
	let last = 0;
	let m: RegExpExecArray | null;
	const keep = (chunk: string) => {
		const t = chunk.trim();
		if (t) sheet.extra.push(t);
	};
	while ((m = re.exec(rest))) {
		const tag = m[0];
		const id = attr(tag, "id");
		const cls = (attr(tag, "class") ?? "").split(/\s+/);
		const tool: SheetTool | null = cls.includes("pen") ? "pen" : cls.includes("marker") ? "marker" : null;
		const pigment = cls.find(isPigment) ?? null;
		const d = attr(tag, "d");
		if (!id || !tool || !pigment || !d || seen.has(id)) continue;
		keep(rest.slice(last, m.index));
		last = m.index + tag.length;
		const xy = pointsOfPath(d);
		// точка пишется чёрточкой нулевой длины (иначе её не видно без плагина) — читается снова точкой
		if (xy.length === 4 && xy[0] === xy[2] && xy[1] === xy[3]) xy.length = 2;
		const ps = (attr(tag, "data-p") ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
		const pts: number[] = [];
		for (let i = 0; i + 1 < xy.length; i += 2) {
			const p = ps[i / 2];
			pts.push(xy[i], xy[i + 1], isFinite(p) && p > 0 ? Math.min(1, p / 100) : 0.5);
		}
		if (!pts.length) continue;
		seen.add(id);
		sheet.strokes.push({ id, tool, pigment, size: num(attr(tag, "data-size"), SIZES[tool][1]), pts });
	}
	keep(rest.slice(last));
	return sheet;
}

const r1 = (v: number) => {
	const s = (Math.round(v * 10) / 10).toFixed(1);
	return s.endsWith(".0") ? s.slice(0, -2) : s;
};

/** средняя толщина штриха — для линии постоянной толщины в самом файле */
export function averageWidth(s: Stroke): number {
	if (s.tool === "marker") return s.size;
	let sum = 0;
	let n = 0;
	for (let i = 2; i < s.pts.length; i += 3) {
		sum += widthAt(s, s.pts[i]);
		n++;
	}
	return n ? sum / n : s.size;
}

/** лист → текст файла */
export function serializeSheet(sheet: Sheet): string {
	const w = Math.round(sheet.w);
	const h = Math.round(sheet.h);
	const light = PIGMENTS.map((p) => `.${p.id}{stroke:${FILE_COLORS[p.id][0]}}`).join("");
	const dark = PIGMENTS.map((p) => `.${p.id}{stroke:${FILE_COLORS[p.id][1]}}`).join("");
	const out = [
		`<svg xmlns="http://www.w3.org/2000/svg" ${SHEET_MARK} data-v="${SHEET_VERSION}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
		`<style>path{fill:none;stroke-linecap:round;stroke-linejoin:round}.marker{opacity:.38}${light}@media (prefers-color-scheme:dark){${dark}}</style>`,
		...sheet.extra,
	];
	for (const s of sheet.strokes) {
		const xy: string[] = [];
		const ps: string[] = [];
		for (let i = 0; i + 2 < s.pts.length; i += 3) {
			xy.push(`${r1(s.pts[i])} ${r1(s.pts[i + 1])}`);
			ps.push(String(Math.max(1, Math.round(s.pts[i + 2] * 100))));
		}
		if (!xy.length) continue;
		// одна точка — короткая чёрточка, иначе без плагина её не видно
		const d = xy.length === 1 ? `M${xy[0]}L${xy[0]}` : `M${xy[0]}L${xy.slice(1).join(" ")}`;
		const p = s.tool === "pen" ? ` data-p="${ps.join(" ")}"` : "";
		out.push(`<path id="${s.id}" class="${s.tool} ${s.pigment}" data-size="${r1(s.size)}" stroke-width="${r1(averageWidth(s))}" d="${d}"${p}/>`);
	}
	out.push("</svg>");
	return out.join("\n") + "\n";
}

// ── штрих: толщина, очертание, упрощение ──

/** толщина пера при нажатии p: лёгкое касание — тонко, сильное — шире */
export function widthAt(s: { tool: SheetTool; size: number }, p: number): number {
	if (s.tool === "marker") return s.size;
	return s.size * (0.3 + 1.15 * Math.pow(Math.max(0, Math.min(1, p)), 0.75));
}

/** убрать лишние точки (Рамер — Дуглас — Пекер) с допуском tol точек листа; нажатие — у оставшихся */
export function simplify(pts: readonly number[], tol = 0.35): number[] {
	const n = pts.length / 3;
	if (n <= 2) return pts.slice();
	const keep = new Uint8Array(n);
	keep[0] = keep[n - 1] = 1;
	const stack: [number, number][] = [[0, n - 1]];
	while (stack.length) {
		const [a, b] = stack.pop()!;
		const ax = pts[a * 3];
		const ay = pts[a * 3 + 1];
		const dx = pts[b * 3] - ax;
		const dy = pts[b * 3 + 1] - ay;
		const len = Math.hypot(dx, dy);
		let best = -1;
		let far = 0;
		for (let i = a + 1; i < b; i++) {
			const px = pts[i * 3] - ax;
			const py = pts[i * 3 + 1] - ay;
			// и нажатие: резкая смена толщины — тоже точка, которую не выбросить
			const dist = (len ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py)) + Math.abs(pts[i * 3 + 2] - (pts[a * 3 + 2] + pts[b * 3 + 2]) / 2) * 3;
			if (dist > far) {
				far = dist;
				best = i;
			}
		}
		if (best > 0 && far > tol) {
			keep[best] = 1;
			stack.push([a, best], [best, b]);
		}
	}
	const out: number[] = [];
	for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
	return out;
}

/** очертание штриха переменной толщины — путь SVG для заливки */
export function strokeOutline(s: Stroke): string {
	const pts = s.pts;
	const n = Math.floor(pts.length / 3);
	if (!n) return "";
	const P = (i: number) => ({ x: pts[i * 3], y: pts[i * 3 + 1], r: widthAt(s, pts[i * 3 + 2]) / 2 });
	// точка или почти точка — кружок
	let span = 0;
	for (let i = 1; i < n; i++) span = Math.max(span, Math.hypot(pts[i * 3] - pts[0], pts[i * 3 + 1] - pts[1]));
	if (n === 1 || span < 0.5) {
		const c = P(0);
		const r = Math.max(c.r, 0.6);
		return `M${r1(c.x - r)} ${r1(c.y)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(2 * r)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-2 * r)} 0Z`;
	}
	// точки, которые стоят на месте, сливаются: иначе направление в них случайное
	const q: { x: number; y: number; r: number }[] = [];
	for (let i = 0; i < n; i++) {
		const c = P(i);
		const prev = q[q.length - 1];
		if (prev && Math.hypot(c.x - prev.x, c.y - prev.y) < 0.2) {
			prev.r = Math.max(prev.r, c.r);
			continue;
		}
		q.push(c);
	}
	// перо: тонкое начало и конец на первых и последних точках, как у настоящего пера
	if (s.tool === "pen" && q.length > 3) {
		const taper = Math.min(4, Math.floor(q.length / 3));
		for (let i = 0; i < taper; i++) {
			const k = 0.55 + (0.45 * (i + 1)) / (taper + 1);
			q[i].r *= k;
			q[q.length - 1 - i].r *= k;
		}
	}
	const left: { x: number; y: number }[] = [];
	const right: { x: number; y: number }[] = [];
	for (let i = 0; i < q.length; i++) {
		const a = q[Math.max(0, i - 1)];
		const b = q[Math.min(q.length - 1, i + 1)];
		let dx = b.x - a.x;
		let dy = b.y - a.y;
		const l = Math.hypot(dx, dy) || 1;
		dx /= l;
		dy /= l;
		const r = Math.max(q[i].r, 0.35);
		left.push({ x: q[i].x - dy * r, y: q[i].y + dx * r });
		right.push({ x: q[i].x + dy * r, y: q[i].y - dx * r });
	}
	const first = q[0];
	const last = q[q.length - 1];
	const rEnd = Math.max(last.r, 0.35);
	const rStart = Math.max(first.r, 0.35);
	// по левому краю вперёд, полукруг на конце, по правому назад, полукруг в начале; углы сглажены
	const smooth = (pts: { x: number; y: number }[]) => {
		let d = "";
		for (let i = 1; i < pts.length - 1; i++) {
			const m = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
			d += `Q${r1(pts[i].x)} ${r1(pts[i].y)} ${r1(m.x)} ${r1(m.y)}`;
		}
		const e = pts[pts.length - 1];
		return d + `L${r1(e.x)} ${r1(e.y)}`;
	};
	const back = right.slice().reverse();
	return (
		`M${r1(left[0].x)} ${r1(left[0].y)}` +
		smooth(left) +
		`A${r1(rEnd)} ${r1(rEnd)} 0 0 1 ${r1(back[0].x)} ${r1(back[0].y)}` +
		smooth(back) +
		`A${r1(rStart)} ${r1(rStart)} 0 0 1 ${r1(left[0].x)} ${r1(left[0].y)}Z`
	);
}

// ── ластик и лассо ──

/** касается ли точка (x, y) с радиусом r штриха */
export function hitsStroke(s: Stroke, x: number, y: number, r: number): boolean {
	// сначала рамка штриха: на густом листе ластик проверяет точки только у тех, что рядом
	const b = strokeBox(s);
	if (!b || x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return false;
	const pts = s.pts;
	const n = Math.floor(pts.length / 3);
	for (let i = 0; i < n; i++) {
		const ax = pts[i * 3];
		const ay = pts[i * 3 + 1];
		const reach = r + widthAt(s, pts[i * 3 + 2]) / 2;
		if (i === n - 1) {
			if (Math.hypot(x - ax, y - ay) <= reach) return true;
			break;
		}
		const bx = pts[i * 3 + 3];
		const by = pts[i * 3 + 4];
		const dx = bx - ax;
		const dy = by - ay;
		const l2 = dx * dx + dy * dy;
		const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
		if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= reach) return true;
	}
	return false;
}

/** внутри ли точка многоугольника (лассо) */
export function insidePolygon(poly: readonly number[], x: number, y: number): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
		const xi = poly[i];
		const yi = poly[i + 1];
		const xj = poly[j];
		const yj = poly[j + 1];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
	}
	return inside;
}

/** штрихи, обведённые лассо: внутри больше половины их точек */
export function strokesInLasso(sheet: Sheet, poly: readonly number[]): string[] {
	if (poly.length < 6) return [];
	const out: string[] = [];
	for (const s of sheet.strokes) {
		const n = Math.floor(s.pts.length / 3);
		let k = 0;
		for (let i = 0; i < n; i++) if (insidePolygon(poly, s.pts[i * 3], s.pts[i * 3 + 1])) k++;
		if (n && k * 2 >= n) out.push(s.id);
	}
	return out;
}

/** рамка штрихов (с их толщиной) */
const boxes = new WeakMap<Stroke, { x0: number; y0: number; x1: number; y1: number } | null>();

/** рамка одного штриха с толщиной; штрих не меняется (правка — новый штрих), поэтому помним */
export function strokeBox(s: Stroke): { x0: number; y0: number; x1: number; y1: number } | null {
	let b = boxes.get(s);
	if (b === undefined) {
		b = boundsOf([s]);
		boxes.set(s, b);
	}
	return b;
}

export function boundsOf(strokes: readonly Stroke[]): { x0: number; y0: number; x1: number; y1: number } | null {
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const s of strokes)
		for (let i = 0; i + 2 < s.pts.length; i += 3) {
			const r = widthAt(s, s.pts[i + 2]) / 2;
			x0 = Math.min(x0, s.pts[i] - r);
			y0 = Math.min(y0, s.pts[i + 1] - r);
			x1 = Math.max(x1, s.pts[i] + r);
			y1 = Math.max(y1, s.pts[i + 1] + r);
		}
	return isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/** точки с точностью файла: координаты до десятой, нажатие до сотой (у маркера нажатия нет — 0.5).
 *  Штрих в памяти тогда совпадает с прочитанным из файла — слияние не принимает его за чужую правку */
export function quantize(pts: readonly number[], tool: SheetTool): number[] {
	const out: number[] = [];
	for (let i = 0; i + 2 < pts.length; i += 3)
		out.push(Math.round(pts[i] * 10) / 10, Math.round(pts[i + 1] * 10) / 10, tool === "marker" ? 0.5 : Math.max(0.01, Math.min(1, Math.round(pts[i + 2] * 100) / 100)));
	return out;
}

/** сдвинуть штрих — новый штрих с тем же id */
export function movedStroke(s: Stroke, dx: number, dy: number): Stroke {
	const pts = s.pts.slice();
	for (let i = 0; i + 2 < pts.length; i += 3) {
		pts[i] += dx;
		pts[i + 1] += dy;
	}
	return { ...s, pts: quantize(pts, s.tool) };
}

/** лист растёт, когда рисуют у правого или нижнего края: на половину, до SHEET_MAX */
export function grownSize(sheet: Sheet, s: Stroke): { w: number; h: number } {
	const b = boundsOf([s]);
	let { w, h } = sheet;
	if (!b) return { w, h };
	const edge = 40;
	if (b.x1 > w - edge && w < SHEET_MAX) w = Math.min(SHEET_MAX, Math.round(w * 1.5));
	if (b.y1 > h - edge && h < SHEET_MAX) h = Math.min(SHEET_MAX, Math.round(h * 1.5));
	return { w, h };
}

// ── слияние правок с другого устройства (как у карт с 0.9, только по штрихам) ──

function sameStroke(a: Stroke, b: Stroke): boolean {
	if (a.tool !== b.tool || a.pigment !== b.pigment || a.size !== b.size || a.pts.length !== b.pts.length) return false;
	// сравнение с точностью файла: координаты до десятой, нажатие до сотой
	for (let i = 0; i < a.pts.length; i++) if (Math.abs(a.pts[i] - b.pts[i]) > (i % 3 === 2 ? 0.006 : 0.051)) return false;
	return true;
}

/** три листа: какой знали (base), наш и тот, что в файле сейчас (theirs) → один.
 *  Новые штрихи — с обеих сторон; убранный с одной стороны — убран; поправленный с одной стороны
 *  и убранный с другой — остаётся поправленным; поправленный с обеих — наш */
export function mergeSheets(base: Sheet, ours: Sheet, theirs: Sheet): Sheet {
	const byId = (s: Sheet) => new Map(s.strokes.map((x) => [x.id, x]));
	const B = byId(base);
	const O = byId(ours);
	const T = byId(theirs);
	const out: Stroke[] = [];
	const used = new Set<string>();
	for (const t of theirs.strokes) {
		const o = O.get(t.id);
		const b = B.get(t.id);
		used.add(t.id);
		if (!o) {
			// у нас его нет: был и мы убрали — убран (если там его не правили); иначе — новый оттуда
			if (b && sameStroke(b, t)) continue;
			out.push(t);
			continue;
		}
		out.push(b && !sameStroke(b, o) ? o : t);
	}
	for (const o of ours.strokes) {
		if (used.has(o.id)) continue;
		const b = B.get(o.id);
		// там его убрали: оставить, только если мы его правили
		if (b && !T.has(o.id)) {
			if (!sameStroke(b, o)) out.push(o);
			continue;
		}
		out.push(o);
	}
	return {
		w: Math.max(ours.w, theirs.w),
		h: Math.max(ours.h, theirs.h),
		strokes: out,
		extra: theirs.extra.length ? theirs.extra : ours.extra,
	};
}

/** имя пигмента по-русски */
export function pigmentName(p: Pigment): string {
	return PIGMENTS.find((x) => x.id === p)?.name ?? p;
}
