import { describe, expect, it } from "vitest";
import { copyName, fileKind, included } from "../../src/core/paths";
import { newerMapFormat, unionText } from "../../src/core/merge";
import { compare, mergeVV } from "../../src/core/vv";

const rules = { configDir: ".obsidian", syncConfig: false };

describe("что ездит", () => {
	it.each([
		["Заметка.md", true],
		[".diary/2026-12-11.age", true],
		["06 Other/Books/Книга.epub", true],
		[".obsidian/app.json", false],
		[".obsidian/workspace.json", false],
		["Ars Sync/История слияний.md", true],
		["Ars Sync/Входящие/x.arspack", false],
		["Ars Sync/Исходящие/x.arspack", false],
		["Ars Sync/До сверки/2026-12-11 14-05/А.md", false],
		[".trash/А.md", false],
		["Где-то/пакет.arspack", false],
	])("%s → %s", (p, ok) => expect(included(p, rules)).toBe(ok));

	it("настройки Obsidian — по переключателю, без workspace, Ars Sync и LiveSync", () => {
		const on = { ...rules, syncConfig: true };
		expect(included(".obsidian/app.json", on)).toBe(true);
		expect(included(".obsidian/plugins/ars-mappa/main.js", on)).toBe(true);
		expect(included(".obsidian/workspace-mobile.json", on)).toBe(false);
		expect(included(".obsidian/plugins/ars-sync/state.json", on)).toBe(false);
		expect(included(".obsidian/plugins/obsidian-livesync/data.json", on)).toBe(false);
	});
});

describe("как сливать", () => {
	it("вид файла", () => {
		expect(fileKind("a.md")).toBe("text");
		expect(fileKind("a.svg")).toBe("svg");
		expect(fileKind("a.canvas")).toBe("whole");
		expect(fileKind("a.pdf")).toBe("binary");
		expect(fileKind(".diary/x.age")).toBe("binary");
	});
	it("копия рядом", () => expect(copyName("Files/Эскиз.png", "iPhone 11.12")).toBe("Files/Эскиз (iPhone 11.12).png"));
	it("карта новее v1", () => {
		expect(newerMapFormat("%% карта %%\n- a")).toBe(false);
		expect(newerMapFormat("текст\n%% схема · v2 %%\n- a")).toBe(true);
	});
	it("без общей основы — всё из обеих, общее один раз", () => expect(unionText("a\nb\nc", "a\nx\nc")).toBe("a\nb\nx\nc"));
	it("версии", () => {
		expect(compare({ a: 2 }, { a: 1 })).toBe("gt");
		expect(compare({ a: 1, b: 1 }, { a: 2 })).toBe("concurrent");
		expect(mergeVV({ a: 1, b: 3 }, { a: 2 })).toEqual({ a: 2, b: 3 });
	});
});
