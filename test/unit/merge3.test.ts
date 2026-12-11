import { describe, expect, it } from "vitest";
import { matchLines, merge3 } from "../../src/core/merge3";

const base = ["- Путь воина", "\t- Тело", "\t\t- Сила", "\t\t- Бокс", "\t- Дух", "\t\t- Молитва", "\t- Разум"];

describe("слияние карты с правкой с другого устройства (0.9)", () => {
	it("правок нет — как было", () => {
		expect(merge3(base, base, base)).toEqual({ lines: base, conflicts: [] });
	});

	it("правка только здесь или только там — она и остаётся", () => {
		const ours = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс по вторникам" : l));
		expect(merge3(base, ours, base).lines).toEqual(ours);
		expect(merge3(base, base, ours).lines).toEqual(ours);
	});

	it("правки в разных мыслях складываются", () => {
		const ours = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс по вторникам" : l));
		const theirs = base.map((l) => (l === "\t\t- Молитва" ? "\t\t- Молитва утром" : l));
		const r = merge3(base, ours, theirs);
		expect(r.conflicts).toEqual([]);
		expect(r.lines).toEqual(["- Путь воина", "\t- Тело", "\t\t- Сила", "\t\t- Бокс по вторникам", "\t- Дух", "\t\t- Молитва утром", "\t- Разум"]);
	});

	it("соседние строки, поправленные с двух устройств, — обе правки", () => {
		const ours = base.map((l) => (l === "\t\t- Сила" ? "\t\t- Сила дома" : l));
		const theirs = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс в зале" : l));
		const r = merge3(base, ours, theirs);
		expect(r.conflicts).toEqual([]);
		expect(r.lines).toContain("\t\t- Сила дома");
		expect(r.lines).toContain("\t\t- Бокс в зале");
	});

	it("новые мысли с двух устройств в одном месте — остаются обе", () => {
		const ours = [...base.slice(0, 4), "\t\t- Бег", ...base.slice(4)];
		const theirs = [...base.slice(0, 4), "\t\t- Плавание", ...base.slice(4)];
		const r = merge3(base, ours, theirs);
		expect(r.conflicts).toEqual([]);
		expect(r.lines.slice(3, 6)).toEqual(["\t\t- Бокс", "\t\t- Бег", "\t\t- Плавание"]);
	});

	it("одна и та же мысль по-разному — остаётся моя, другая — в спорном", () => {
		const ours = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс — утром" : l));
		const theirs = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс — вечером" : l));
		const r = merge3(base, ours, theirs);
		expect(r.lines).toEqual(ours);
		expect(r.conflicts).toEqual([{ base: ["\t\t- Бокс"], ours: ["\t\t- Бокс — утром"], theirs: ["\t\t- Бокс — вечером"] }]);
	});

	it("одинаковая правка с двух сторон — без спора", () => {
		const ours = base.map((l) => (l === "\t- Разум" ? "\t- Ум" : l));
		const r = merge3(base, ours, [...ours]);
		expect(r).toEqual({ lines: ours, conflicts: [] });
	});

	it("убрал здесь — убрано, даже если там добавили рядом", () => {
		const ours = base.filter((l) => l !== "\t\t- Сила");
		const theirs = [...base, "\t- Ремесло"];
		const r = merge3(base, ours, theirs);
		expect(r.conflicts).toEqual([]);
		expect(r.lines).not.toContain("\t\t- Сила");
		expect(r.lines[r.lines.length - 1]).toBe("\t- Ремесло");
	});

	it("там поправили мысль, тут добавили ветку под ней — поправленная первой, ветка под ней", () => {
		const ours = [...base.slice(0, 4), "\t\t\t- джеб", ...base.slice(4)];
		const theirs = base.map((l) => (l === "\t\t- Бокс" ? "\t\t- Бокс в зале" : l));
		const r = merge3(base, ours, theirs);
		expect(r.conflicts).toEqual([]);
		expect(r.lines.slice(3, 5)).toEqual(["\t\t- Бокс в зале", "\t\t\t- джеб"]);
	});

	it("там убрали мысль, тут её поправили — поправленная остаётся", () => {
		const ours = base.map((l) => (l === "\t- Разум" ? "\t- Разум и речь" : l));
		const theirs = base.filter((l) => l !== "\t- Разум");
		expect(merge3(base, ours, theirs).lines).toContain("\t- Разум и речь");
	});

	it("общая подпоследовательность: совпадения по порядку", () => {
		const m = matchLines(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]);
		expect([...m]).toEqual([0, -1, 2, 3]);
	});
});
