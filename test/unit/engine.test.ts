import { describe, expect, it } from "vitest";
import { Device, pair, send, settle, PHRASE } from "./helpers";
import { HISTORY } from "../../src/core/paths";
import { serializeSheet, newSheet } from "../../src/core/sheet";
import { bytesSource } from "../../src/core/package";

const devices = () => [new Device("pad0001", "iPad"), new Device("phone01", "iPhone")] as const;

describe("пара и первая сверка", () => {
	it("одинаковые хранилища: вопроса нет, ничего не меняется", async () => {
		const [pad, phone] = devices();
		for (const d of [pad, phone]) {
			d.write("Заметка.md", "# Заметка\nтекст\n");
			d.write("06 Other/Archive/Files/Эскиз.png", new Uint8Array([1, 2, 3, 4]));
		}
		await phone.engine.createPair("iPhone", PHRASE);
		const o = await pad.open(await phone.pack(), true);
		expect(o.first).toMatchObject({ same: 2, differ: [], onlyThere: [], onlyHere: [] });
		const r = await pad.engine.apply(o);
		expect(r.first).toBe(true);
		expect(r.same).toBe(2);
		await phone.receive(await pad.pack());
		expect(pad.vault()).toEqual(phone.vault());
		await phone.engine.scan();
		await pad.engine.scan();
		expect(phone.engine.pending()).toBe(0);
		await send(phone, pad);
		expect(pad.engine.pending()).toBe(0);
	});

	it("«Где свежее? — на iPad»: две недели писал на iPad — iPhone становится как iPad, старое — в «До сверки»", async () => {
		const [pad, phone] = devices();
		phone.write("Старая.md", "было\n");
		phone.write("Только на iPhone.md", "черновик\n");
		phone.write("Общая.md", "одинаково\n");
		pad.write("Старая.md", "было\nи две недели правок\n");
		pad.write("Новая.md", "новое на iPad\n");
		pad.write("Общая.md", "одинаково\n");
		await phone.engine.createPair("iPhone", PHRASE);
		const o = await pad.open(await phone.pack(), true);
		expect(o.first?.differ).toEqual(["Старая.md"]);
		expect(o.first?.onlyThere).toEqual(["Только на iPhone.md"]);
		expect(o.first?.onlyHere).toEqual(["Новая.md"]);
		await expect(pad.engine.apply(o)).rejects.toThrow();
		const o2 = await pad.open(await phone.pack());
		await pad.engine.apply(o2, "here");
		const r = await phone.receive(await pad.pack());
		expect(phone.vault()).toEqual(pad.vault());
		expect(r.aside.sort()).toEqual(["Только на iPhone.md", "Старая.md"].sort());
		const aside = [...phone.fs.files.keys()].filter((p) => p.startsWith("Ars Sync/До сверки/"));
		expect(aside.length).toBe(2);
		expect(aside.some((p) => p.endsWith("/Старая.md") && phone.read(p) === "было\n")).toBe(true);
		expect(aside.some((p) => p.endsWith("/Только на iPhone.md"))).toBe(true);
		// дальше — обычный обмен
		pad.write("Новая.md", "новое на iPad\nещё\n");
		await send(pad, phone);
		expect(phone.read("Новая.md")).toBe("новое на iPad\nещё\n");
	});

	it("«На другом устройстве»: здешнее заменяется версией оттуда (ещё один пакет), только здешнее — в «До сверки»", async () => {
		const [pad, phone] = devices();
		phone.write("А.md", "свежее с iPhone\n");
		phone.write("Б.md", "только на iPhone\n");
		pad.write("А.md", "старое на iPad\n");
		pad.write("В.md", "только на iPad\n");
		await phone.engine.createPair("iPhone", PHRASE);
		const r1 = await pad.receive(await phone.pack(), "there", true);
		expect(r1.aside).toEqual(["В.md"]);
		expect(r1.waiting.sort()).toEqual(["А.md", "Б.md"]);
		expect(pad.read("А.md")).toBe("старое на iPad\n"); // пока на месте
		await send(pad, phone); // ответ: «пришли недостающее»
		const r3 = await send(phone, pad);
		expect(r3.updated).toEqual(["А.md"]);
		expect(pad.vault()).toEqual(phone.vault());
		expect(pad.read("А.md")).toBe("свежее с iPhone\n");
		expect([...pad.fs.files.keys()].filter((p) => p.startsWith("Ars Sync/До сверки/")).length).toBe(2);
	});

	it("«По каждому файлу»: остаётся то, что правили позже, файлы с одной стороны — у обоих", async () => {
		const [pad, phone] = devices();
		pad.write("Старее на iPad.md", "iPad\n");
		phone.write("Старее на iPad.md", "iPhone, позже\n");
		phone.write("Старее на iPhone.md", "iPhone\n");
		pad.write("Старее на iPhone.md", "iPad, позже\n");
		pad.write("Только iPad.md", "a\n");
		phone.write("Только iPhone.md", "b\n");
		await phone.engine.createPair("iPhone", PHRASE);
		await pad.receive(await phone.pack(), "newer", true);
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
		expect(pad.read("Старее на iPad.md")).toBe("iPhone, позже\n");
		expect(pad.read("Старее на iPhone.md")).toBe("iPad, позже\n");
		expect(pad.read("Только iPad.md")).toBe("a\n");
		expect(pad.read("Только iPhone.md")).toBe("b\n");
	});

	it("неверная фраза при присоединении — отказ, хранилище не тронуто", async () => {
		const [pad, phone] = devices();
		pad.write("Заметка.md", "x\n");
		await phone.engine.createPair("iPhone", PHRASE);
		const inv = await phone.pack();
		await expect(pad.engine.open(bytesSource(inv), { name: "iPad", phrase: "другая фраза" })).rejects.toThrow(/другая фраза/);
		expect(pad.engine.paired).toBe(false);
		expect(pad.vault()).toEqual({ "Заметка.md": "x\n" });
	});

	it("фраза: регистр, «ё» и пробелы не важны", async () => {
		const [pad, phone] = devices();
		await phone.engine.createPair("iPhone", "  Пепел   ворон ЗВЁЗДЫ ");
		const inv = await phone.pack();
		const o = await pad.engine.open(bytesSource(inv), { name: "iPad", phrase: "пепел ворон звезды" });
		expect(o.manifest.kind).toBe("inventory");
	});
});

describe("обычный обмен", () => {
	it("правка только на одном — приезжает; в одну сторону, без ответа — тоже", async () => {
		const [pad, phone] = devices();
		pad.write("Заметка.md", "один\n");
		await pair(pad, phone);
		pad.write("Заметка.md", "один\nдва\n");
		const r = await send(pad, phone);
		expect(r.updated).toEqual(["Заметка.md"]);
		expect(phone.read("Заметка.md")).toBe("один\nдва\n");
		// ещё правка, без ответа — следующий пакет везёт последнее
		pad.write("Заметка.md", "один\nдва\nтри\n");
		await send(pad, phone);
		expect(phone.read("Заметка.md")).toBe("один\nдва\nтри\n");
	});

	it("новые заметки с обоих — просто появляются", async () => {
		const [pad, phone] = devices();
		await pair(pad, phone);
		pad.write("С iPad.md", "a\n");
		phone.write("С iPhone.md", "b\n");
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
		expect(Object.keys(pad.vault()).sort()).toEqual(["С iPad.md", "С iPhone.md"].sort());
		expect(pad.fs.files.has(HISTORY)).toBe(false);
	});

	it("одна заметка, разные места — обе правки", async () => {
		const [pad, phone] = devices();
		pad.write("Путь.md", "# Путь\n- тело\n- душа\n- дух\n");
		await pair(pad, phone);
		pad.write("Путь.md", "# Путь\n- тело: бокс\n- душа\n- дух\n");
		phone.write("Путь.md", "# Путь\n- тело\n- душа\n- дух: молитва\n");
		const r = await send(pad, phone);
		expect(r.merged).toEqual(["Путь.md"]);
		expect(r.conflicts).toEqual([]);
		expect(phone.read("Путь.md")).toBe("# Путь\n- тело: бокс\n- душа\n- дух: молитва\n");
		await send(phone, pad);
		expect(pad.read("Путь.md")).toBe(phone.read("Путь.md"));
	});

	it("одна строка по-разному — в заметке поздняя правка, другая — в «Истории слияний»", async () => {
		const [pad, phone] = devices();
		pad.write("Путь.md", "- тело\n- дух\n");
		await pair(pad, phone);
		phone.write("Путь.md", "- тело: бег\n- дух\n");
		pad.write("Путь.md", "- тело: бокс\n- дух\n"); // позже
		const r = await send(phone, pad);
		expect(r.conflicts).toEqual(["Путь.md"]);
		expect(pad.read("Путь.md")).toBe("- тело: бокс\n- дух\n");
		const h = pad.read(HISTORY)!;
		expect(h).toContain("[[Путь]]");
		expect(h).toContain("Осталось (iPad)");
		expect(h).toContain("Было на iPhone");
		expect(h).toContain("- тело: бег");
		await settle(pad, phone);
		expect(phone.vault()).toEqual(pad.vault());
		expect(phone.read(HISTORY)).toContain("- тело: бег");
	});

	it("одно имя создано на обоих (ежедневная заметка из шаблона) — общее один раз, дописанное — всё", async () => {
		const [pad, phone] = devices();
		await pair(pad, phone);
		const tpl = "# 11 декабря 2026\n## Утро\n\n## Вечер\n";
		pad.write("Daily/11 декабря 2026.md", tpl.replace("## Утро\n", "## Утро\n- зарядка\n"));
		phone.write("Daily/11 декабря 2026.md", tpl.replace("## Вечер\n", "## Вечер\n- прогулка\n"));
		await settle(pad, phone);
		const t = pad.read("Daily/11 декабря 2026.md")!;
		expect(t).toBe(phone.read("Daily/11 декабря 2026.md"));
		expect(t.match(/# 11 декабря 2026/g)?.length).toBe(1);
		expect(t).toContain("- зарядка");
		expect(t).toContain("- прогулка");
	});

	it("правка против удаления — побеждает правка (в обе стороны)", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "a\n");
		pad.write("Б.md", "b\n");
		await pair(pad, phone);
		pad.fs.files.delete("А.md");
		phone.write("А.md", "a\nправка\n");
		phone.fs.files.delete("Б.md");
		pad.write("Б.md", "b\nправка\n");
		const r = await send(pad, phone);
		expect(r.kept).toEqual(["А.md"]);
		expect(phone.read("Б.md")).toBe("b\nправка\n");
		await settle(pad, phone);
		expect(pad.read("А.md")).toBe("a\nправка\n");
		expect(phone.read("Б.md")).toBe("b\nправка\n");
		expect(pad.vault()).toEqual(phone.vault());
	});

	it("рядом с LiveSync: правку уже привезли на оба устройства — пакет её пропускает, спора и Истории нет", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		// LiveSync привёз одну и ту же правку на оба устройства
		pad.write("А.md", "1\n2 с LiveSync\n");
		phone.write("А.md", "1\n2 с LiveSync\n");
		pad.write("Новая из LiveSync.md", "x\n");
		phone.write("Новая из LiveSync.md", "x\n");
		const r = await send(pad, phone);
		expect(r.updated.length + r.added.length + r.merged.length + r.conflicts.length).toBe(0);
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
		expect(pad.fs.files.has(HISTORY)).toBe(false);
		expect(phone.fs.files.has(HISTORY)).toBe(false);
	});

	it("удалено — удаляется на другом (в корзину)", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "a\n");
		await pair(pad, phone);
		pad.fs.files.delete("А.md");
		const r = await send(pad, phone);
		expect(r.deleted).toEqual(["А.md"]);
		expect(phone.fs.trashed).toEqual(["А.md"]);
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
	});

	it("переименование — на месте, без дубля; переименовал и поправил — обе правки", async () => {
		const [pad, phone] = devices();
		pad.write("Старое имя.md", "- раз\n- два\n");
		await pair(pad, phone);
		await pad.fs.move("Старое имя.md", "Папка/Новое имя.md");
		pad.engine.hintRename("Старое имя.md", "Папка/Новое имя.md");
		phone.write("Старое имя.md", "- раз\n- два\n- три с iPhone\n");
		const r = await send(pad, phone);
		expect(r.renamed).toEqual([{ from: "Старое имя.md", to: "Папка/Новое имя.md" }]);
		expect(phone.read("Старое имя.md")).toBeUndefined();
		expect(phone.read("Папка/Новое имя.md")).toBe("- раз\n- два\n- три с iPhone\n");
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
		expect(Object.keys(pad.vault())).toEqual(["Папка/Новое имя.md"]);
	});

	it("переименование без подсказки Obsidian — узнаётся по отпечатку", async () => {
		const [pad, phone] = devices();
		pad.write("Эскиз.png", new Uint8Array([9, 9, 9]));
		await pair(pad, phone);
		await pad.fs.move("Эскиз.png", "Files/Эскиз.png");
		const r = await send(pad, phone);
		expect(r.renamed).toEqual([{ from: "Эскиз.png", to: "Files/Эскиз.png" }]);
		expect(Object.keys(phone.vault())).toEqual(["Files/Эскиз.png"]);
	});

	it("здесь переименовали, там поправили на старом месте — правка ложится на новое, дубля нет", async () => {
		const [pad, phone] = devices();
		pad.write("О.md", "- раз\n");
		await pair(pad, phone);
		await pad.fs.move("О.md", "Х.md");
		pad.engine.hintRename("О.md", "Х.md");
		await pad.engine.scan();
		phone.write("О.md", "- раз\n- два\n");
		await send(phone, pad);
		expect(Object.keys(pad.vault())).toEqual(["Х.md"]);
		expect(pad.read("Х.md")).toBe("- раз\n- два\n");
		await settle(pad, phone);
		expect(phone.vault()).toEqual(pad.vault());
	});

	it("переименовали по-разному на обоих — одно имя (позднее), другое — в Истории", async () => {
		const [pad, phone] = devices();
		pad.write("О.md", "- раз\n");
		await pair(pad, phone);
		await phone.fs.move("О.md", "Y.md");
		phone.engine.hintRename("О.md", "Y.md");
		await phone.engine.scan();
		await pad.fs.move("О.md", "X.md");
		pad.engine.hintRename("О.md", "X.md");
		await pad.engine.scan(); // позже
		await settle(pad, phone);
		expect(Object.keys(pad.vault()).filter((p) => p.endsWith(".md") && !p.startsWith("Ars Sync"))).toEqual(["X.md"]);
		expect(phone.vault()).toEqual(pad.vault());
		expect(pad.read(HISTORY)).toContain("Y.md");
	});

	it("картинка изменена на обоих — позднее на месте, другое рядом копией, ничего не потеряно", async () => {
		const [pad, phone] = devices();
		pad.write("Эскиз.png", new Uint8Array([1]));
		await pair(pad, phone);
		phone.write("Эскиз.png", new Uint8Array([2]));
		pad.write("Эскиз.png", new Uint8Array([3])); // позже
		const r = await send(pad, phone);
		expect(r.copies.length).toBe(1);
		expect(phone.fs.files.get("Эскиз.png")!.data).toEqual(new Uint8Array([3]));
		expect(phone.fs.files.get(r.copies[0])!.data).toEqual(new Uint8Array([2]));
		expect(r.copies[0]).toMatch(/^Эскиз \(iPhone \d\d\.\d\d\)\.png$/);
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
	});

	it("большой файл едет кадрами и доезжает целым", async () => {
		const [pad, phone] = devices();
		await pair(pad, phone);
		const big = new Uint8Array(3 * 1024 * 1024 + 123).map((_, i) => (i * 31) % 251);
		pad.write("Books/Книга.pdf", big);
		await send(pad, phone);
		expect(phone.fs.files.get("Books/Книга.pdf")!.data).toEqual(big);
	});

	it("пустой файл", async () => {
		const [pad, phone] = devices();
		await pair(pad, phone);
		pad.write("Пусто.md", "");
		await send(pad, phone);
		expect(phone.read("Пусто.md")).toBe("");
	});

	it("повторный пакет безвреден, старый — не нужен", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		pad.write("А.md", "1\n2\n");
		const p1 = await pad.pack();
		pad.write("А.md", "1\n2\n3\n");
		const p2 = await pad.pack();
		await phone.receive(p2);
		expect(phone.read("А.md")).toBe("1\n2\n3\n");
		const o = await phone.open(p2);
		expect(o.repeat).toBe(true);
		await phone.engine.apply(o);
		const old = await phone.open(p1);
		expect(old.old).toBe(true);
		await phone.engine.apply(old);
		expect(phone.read("А.md")).toBe("1\n2\n3\n");
	});

	it("свой пакет на том же устройстве — отказ", async () => {
		const [pad, phone] = devices();
		await pair(pad, phone);
		pad.write("А.md", "1\n");
		const p = await pad.pack();
		await expect(pad.open(p)).rejects.toThrow(/этого же устройства/);
	});

	it("что ездит: .diary — да, workspace.json и данные Ars Sync — нет, .obsidian — по переключателю", async () => {
		const [pad, phone] = devices();
		pad.write(".diary/2026-12-11.age", new Uint8Array([7, 7]));
		pad.write(".obsidian/workspace.json", "{}");
		pad.write(".obsidian/workspace-mobile.json", "{}");
		pad.write(".obsidian/app.json", '{"a":1}');
		pad.write(".obsidian/snippets/x.css", "a{}");
		await pair(pad, phone);
		expect(phone.fs.files.get(".diary/2026-12-11.age")!.data).toEqual(new Uint8Array([7, 7]));
		expect(phone.read(".obsidian/app.json")).toBeUndefined();
		pad.rules.syncConfig = true;
		phone.rules.syncConfig = true;
		await settle(pad, phone);
		expect(phone.read(".obsidian/app.json")).toBe('{"a":1}');
		expect(phone.read(".obsidian/snippets/x.css")).toBe("a{}");
		expect(phone.read(".obsidian/workspace.json")).toBeUndefined();
		expect([...phone.fs.files.keys()].some((p) => p.startsWith(".obsidian/plugins/ars-sync/") && p.includes("state.json"))).toBe(true);
		const padState = pad.fs.text(".obsidian/plugins/ars-sync/state.json");
		const phoneState = phone.fs.text(".obsidian/plugins/ars-sync/state.json");
		expect(padState).not.toBe(phoneState);
	});

	it("перезапуск: опись и пара сохраняются", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		await pad.restart();
		await phone.restart();
		pad.write("А.md", "1\n2\n");
		await send(pad, phone);
		expect(phone.read("А.md")).toBe("1\n2\n");
	});

	it("копия хранилища на другом устройстве не выдаёт себя за то же устройство", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		const clone = new Device("clone01", "iPad 2");
		for (const [p, f] of pad.fs.files) clone.fs.files.set(p, f);
		await clone.restart();
		expect(clone.engine.wasReset).toBe(true);
		expect(clone.engine.paired).toBe(false);
	});
});

describe("карты Mappa", () => {
	const MAP = "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Сила\n\t\t- Бокс\n\t- Дух\n\t\t- Молитва\n";

	it("разные мысли одной карты — обе правки, спорная — в Историю", async () => {
		const [pad, phone] = devices();
		pad.write("Карты/Путь воина.md", MAP);
		await pair(pad, phone);
		phone.write("Карты/Путь воина.md", MAP.replace("\t\t- Сила", "\t\t- Сила дома") + "\t- Разум\n");
		pad.write("Карты/Путь воина.md", MAP.replace("\t\t- Молитва", "\t\t- Молитва утром").replace("\t\t- Сила", "\t\t- Сила в зале"));
		await send(phone, pad);
		const t = pad.read("Карты/Путь воина.md")!;
		expect(t).toContain("\t- Разум");
		expect(t).toContain("\t\t- Молитва утром");
		expect(t).toContain("\t\t- Сила в зале");
		expect(pad.read(HISTORY)).toContain("Сила дома");
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
	});

	it("карта формата новее v1 — по строкам не сливается: позднее на месте, другое целиком в Истории", async () => {
		const [pad, phone] = devices();
		const v2 = MAP.replace("%% карта %%", "%% карта · v2 %%");
		pad.write("К.md", v2);
		await pair(pad, phone);
		phone.write("К.md", v2.replace("Бокс", "Бокс 1"));
		pad.write("К.md", v2.replace("Молитва", "Молитва 2"));
		await send(phone, pad);
		expect(pad.read("К.md")).toBe(v2.replace("Молитва", "Молитва 2"));
		expect(pad.read(HISTORY)).toContain("Бокс 1");
	});

	it("рукописный лист — по штрихам", async () => {
		const [pad, phone] = devices();
		const stroke = (id: string, y: number) => ({ id, tool: "pen" as const, pigment: "ink" as const, size: 3.6, pts: [10, y, 0.5, 100, y, 0.5] });
		const sheet = (...ids: [string, number][]) => serializeSheet({ ...newSheet(), strokes: ids.map(([id, y]) => stroke(id, y)) });
		pad.write("Лист.svg", sheet(["aaaaaa", 10]));
		await pair(pad, phone);
		phone.write("Лист.svg", sheet(["aaaaaa", 10], ["bbbbbb", 50]));
		pad.write("Лист.svg", sheet(["aaaaaa", 10], ["cccccc", 90]));
		await send(phone, pad);
		const t = pad.read("Лист.svg")!;
		expect(t).toContain('id="bbbbbb"');
		expect(t).toContain('id="cccccc"');
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
	});
});
