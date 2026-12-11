// Взято из Mappa (ars-mappa, src/core/merge3.ts) без изменений: Ars Sync сливает заметки и карты тем же кодом.
// Слияние трёх версий карты по строкам (0.9): общая основа, моя правка и та, что приехала синхронизацией.
// Каждая сторона — правка основы: какие строки убрали и что вставили между строками. Правки складываются:
// убранное хоть где-то — убрано, вставленное в одно место и тут и там — остаётся и то и другое.
// Спор — только когда одну и ту же строку поправили по-разному: остаётся моя (последняя), другая — в «спорном».
// Строки уже приведены к одному виду (serializeDoc), поэтому разница — только настоящие правки.

export interface MergeConflict {
	/** как было в основе */
	base: string[];
	/** что осталось (моя правка) */
	ours: string[];
	/** что было на другом устройстве — не вошло */
	theirs: string[];
}

export interface MergeResult {
	lines: string[];
	conflicts: MergeConflict[];
}

/** больше стольких клеток таблица совпадений не считается: середина без совпадений — честно «всё поменялось» */
const MAX_CELLS = 4_000_000;

/** для каждой строки a — номер такой же строки b в общей подпоследовательности (или -1) */
export function matchLines(a: string[], b: string[]): Int32Array {
	const out = new Int32Array(a.length).fill(-1);
	// общее начало и общий конец — без таблицы
	let pre = 0;
	while (pre < a.length && pre < b.length && a[pre] === b[pre]) {
		out[pre] = pre;
		pre++;
	}
	let suf = 0;
	while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
		out[a.length - 1 - suf] = b.length - 1 - suf;
		suf++;
	}
	const n = a.length - pre - suf;
	const m = b.length - pre - suf;
	if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) return out;
	// строки — числами: сравнение быстрее
	const ids = new Map<string, number>();
	const idOf = (s: string) => {
		let v = ids.get(s);
		if (v === undefined) {
			v = ids.size;
			ids.set(s, v);
		}
		return v;
	};
	const x = new Int32Array(n);
	const y = new Int32Array(m);
	for (let i = 0; i < n; i++) x[i] = idOf(a[pre + i]);
	for (let j = 0; j < m; j++) y[j] = idOf(b[pre + j]);
	// длина общей подпоследовательности хвостов: L[i][j] для x[i..], y[j..]
	const w = m + 1;
	const L = new Uint32Array((n + 1) * w);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
		}
	}
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (x[i] === y[j]) {
			out[pre + i] = pre + j;
			i++;
			j++;
		} else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++;
		else j++;
	}
	return out;
}

/** правка основы: какие её строки убраны и что вставлено перед строкой g (ins[n] — в конце) */
interface Edit {
	del: Uint8Array;
	ins: string[][];
}

function editOf(base: string[], other: string[]): Edit {
	const n = base.length;
	const match = matchLines(base, other);
	const del = new Uint8Array(n);
	const ins: string[][] = Array.from({ length: n + 1 }, () => []);
	let q = 0;
	for (let p = 0; p < n; p++) {
		const at = match[p];
		if (at < 0) {
			del[p] = 1;
			continue;
		}
		// строки, вставленные перед этой строкой основы (после убранных перед ней)
		while (q < at) ins[p].push(other[q++]);
		q = at + 1;
	}
	while (q < other.length) ins[n].push(other[q++]);
	return { del, ins };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);

/** слить: base — общая основа, ours — моя версия, theirs — приехавшая */
export function merge3(base: string[], ours: string[], theirs: string[]): MergeResult {
	if (same(ours, theirs) || same(theirs, base)) return { lines: [...ours], conflicts: [] };
	if (same(ours, base)) return { lines: [...theirs], conflicts: [] };
	const n = base.length;
	const o = editOf(base, ours);
	const t = editOf(base, theirs);
	const out: string[] = [];
	const conflicts: MergeConflict[] = [];
	for (let g = 0; g <= n; g++) {
		const io = o.ins[g];
		const it = t.ins[g];
		if (io.length && it.length && !same(io, it)) {
			// убранные перед этим местом строки основы — одни и те же у обеих сторон? Тогда это одна и та же строка,
			// поправленная по-разному (убрали и вставили на её месте своё)
			let r = g - 1;
			while (r >= 0 && o.del[r] && t.del[r]) r--;
			if (r < g - 1) {
				out.push(...io);
				conflicts.push({ base: base.slice(r + 1, g), ours: io, theirs: it });
			} else if (g > 0 && t.del[g - 1] && !o.del[g - 1]) {
				// там строку поправили (вставили на место убранной), тут — добавили новое после неё: сначала поправленная
				out.push(...it, ...io);
			} else out.push(...io, ...it);
		} else if (io.length) out.push(...io);
		else if (it.length) out.push(...it);
		// строка основы остаётся, только если её не убрали ни тут, ни там
		if (g < n && !o.del[g] && !t.del[g]) out.push(base[g]);
	}
	return { lines: out, conflicts };
}
