// Версии файла — счётчики правок по устройствам («iPad 41 · iPhone 17»). По ним без часов видно,
// новее приехавшая версия, старее или правки шли параллельно (тогда — слияние).

export type VV = Record<string, number>;
export type Order = "equal" | "gt" | "lt" | "concurrent";

/** a по отношению к b */
export function compare(a: VV, b: VV): Order {
	let gt = false;
	let lt = false;
	for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
		const x = a[k] ?? 0;
		const y = b[k] ?? 0;
		if (x > y) gt = true;
		else if (x < y) lt = true;
	}
	if (gt && lt) return "concurrent";
	if (gt) return "gt";
	if (lt) return "lt";
	return "equal";
}

/** a включает b (a новее или та же) */
export const covers = (a: VV, b: VV): boolean => {
	const o = compare(a, b);
	return o === "equal" || o === "gt";
};

export function mergeVV(a: VV, b: VV): VV {
	const out: VV = { ...a };
	for (const [k, v] of Object.entries(b)) if ((out[k] ?? 0) < v) out[k] = v;
	return out;
}

export const sameVV = (a: VV, b: VV): boolean => compare(a, b) === "equal";
