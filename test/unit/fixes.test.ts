// Найдено при проверке 0.1.0: сброс пары на одном устройстве, потерянный пакет с просьбой, настройки только у одного,
// два действия сразу, файл, который не прочитался.
import { describe, expect, it } from "vitest";
import { Device, pair, send, settle, PHRASE } from "./helpers";
import { bytesSource } from "../../src/core/package";

const devices = () => [new Device("pad0001", "iPad"), new Device("phone01", "iPhone")] as const;

describe("исправления после проверки 0.1.0", () => {
	it("«Забыть пару» на iPhone и снова в ту же пару: пакеты не считаются старыми, всё сходится", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		for (let i = 0; i < 3; i++) {
			pad.write("А.md", `1\n${i}\n`);
			await settle(pad, phone);
		}
		await phone.engine.forget();
		phone.write("Б.md", "с iPhone, пока был вне пары\n");
		// iPad шлёт опись (сверка заново), iPhone присоединяется той же фразой
		const inv = await pad.pack("inventory");
		await phone.engine.open(bytesSource(inv), { name: "iPhone", phrase: PHRASE }).then((o) => phone.engine.apply(o, "newer"));
		const r = await send(phone, pad);
		expect(r).toBeTruthy();
		await settle(pad, phone);
		expect(pad.vault()).toEqual(phone.vault());
		expect(pad.read("Б.md")).toBe("с iPhone, пока был вне пары\n");
		pad.write("А.md", "1\nпосле\n");
		await send(pad, phone);
		expect(phone.read("А.md")).toBe("1\nпосле\n");
	});

	it("пакет с «пришли недостающее» потерялся — просьба повторяется в следующем, недостающее приезжает", async () => {
		const [pad, phone] = devices();
		phone.write("Только iPhone.md", "x\n");
		await phone.engine.createPair("iPhone", PHRASE);
		await pad.receive(await phone.pack(), "there", true);
		expect(pad.engine.st.need).toEqual(["Только iPhone.md"]);
		await pad.pack(); // потерялся
		await send(pad, phone); // следующий дошёл
		await send(phone, pad);
		expect(pad.read("Только iPhone.md")).toBe("x\n");
		expect(pad.engine.st.need).toEqual([]);
	});

	it("настройки Obsidian включены только на одном — другой их не пишет", async () => {
		const [pad, phone] = devices();
		pad.rules.syncConfig = true;
		pad.write(".obsidian/app.json", '{"a":1}');
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		expect(phone.read(".obsidian/app.json")).toBeUndefined();
		expect(phone.read("А.md")).toBe("1\n");
		expect(phone.engine.st.need).toEqual([]);
	});

	it("путь с «..» из пакета не пишется", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		pad.write("Б.md", "2\n");
		const o = await phone.open(await pad.pack());
		o.manifest.entries.forEach((e) => {
			if (e.p === "Б.md") e.p = "../Б.md";
		});
		await phone.engine.apply(o);
		expect([...phone.fs.files.keys()].some((p) => p.includes(".."))).toBe(false);
	});

	it("два действия сразу (отправка во время сверки) — по очереди, опись цела", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		pad.write("А.md", "1\n2\n");
		const [pkg] = await Promise.all([pad.pack(), pad.engine.scan(), pad.engine.scan()]);
		await phone.receive(pkg);
		expect(phone.read("А.md")).toBe("1\n2\n");
	});

	it("файл не прочитался при сверке — пропущен, не считается удалённым", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		pad.write("Б.md", "2\n");
		await pair(pad, phone);
		pad.write("Б.md", "2\n3\n");
		const orig = pad.fs.readStream.bind(pad.fs);
		pad.fs.readStream = (p: string) => (p === "Б.md" ? (async function* () { throw new Error("занят"); })() : orig(p));
		await pad.engine.scan();
		expect(pad.engine.st.index["Б.md"].k).toBe("f");
		pad.fs.readStream = orig;
		await send(pad, phone);
		expect(phone.read("Б.md")).toBe("2\n3\n");
	});

	it("открыли пакет и не приняли — временные файлы убираются при следующем запуске", async () => {
		const [pad, phone] = devices();
		pad.write("А.md", "1\n");
		await pair(pad, phone);
		pad.write("А.md", "1\n2\n");
		await phone.open(await pad.pack());
		expect([...phone.fs.files.keys()].some((p) => p.includes("/tmp/"))).toBe(true);
		await phone.restart();
		expect([...phone.fs.files.keys()].some((p) => p.includes("/tmp/"))).toBe(false);
	});
});
