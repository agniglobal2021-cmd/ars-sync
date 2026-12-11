import { describe, expect, it } from "vitest";
import { Device, pair, PHRASE } from "./helpers";
import { bytesSource, HEADER_SIZE, PackageError } from "../../src/core/package";
import { deriveMaster, normalizePhrase } from "../../src/core/crypto";
import { fromUtf8 } from "../../src/core/bytes";

async function paired() {
	const pad = new Device("pad0001", "iPad");
	const phone = new Device("phone01", "iPhone");
	pad.write("Секрет.md", "тайное слово абракадабра\n");
	await pair(pad, phone);
	pad.write("Секрет.md", "тайное слово абракадабра\nещё тайное\n");
	pad.write("Большая.pdf", new Uint8Array(2_500_000).map((_, i) => i % 256));
	return { pad, phone, pkg: await pad.pack() };
}

describe("шифрование и пакет", () => {
	it("в пакете открыто нет ни текста, ни имён файлов", async () => {
		const { pkg } = await paired();
		const text = fromUtf8(pkg);
		expect(text.startsWith("ARSSYNC1")).toBe(true);
		expect(text).not.toContain("абракадабра");
		expect(text).not.toContain("Секрет");
		expect(text).not.toContain("Большая");
		expect(text).not.toContain("iPad");
	});

	it("целый пакет принимается", async () => {
		const { phone, pkg } = await paired();
		const r = await phone.receive(pkg);
		expect(r.updated).toContain("Секрет.md");
		expect(r.added).toContain("Большая.pdf");
	});

	const broken = async (mutate: (b: Uint8Array) => Uint8Array, code: string) => {
		const { phone, pkg } = await paired();
		const before = phone.vault();
		const err = await phone.open(mutate(pkg.slice())).catch((e) => e);
		expect(err).toBeInstanceOf(PackageError);
		expect((err as PackageError).code).toBe(code);
		expect(phone.vault()).toEqual(before);
		expect([...phone.fs.files.keys()].some((p) => p.includes("/tmp/"))).toBe(false);
	};

	it("подмена байта в середине — отказ, хранилище не тронуто", () =>
		broken((b) => {
			b[Math.floor(b.length / 2)] ^= 1;
			return b;
		}, "broken"));

	it("подмена описи (первый кадр) — отказ", () =>
		broken((b) => {
			b[HEADER_SIZE + 20] ^= 1;
			return b;
		}, "key"));

	it("обрезанный пакет — отказ", () => broken((b) => b.slice(0, b.length - 100), "truncated"));

	it("без последнего кадра — отказ", () =>
		broken((b) => {
			// длина последнего кадра: 5 байт заголовка + 1 тип + 16 тега
			return b.slice(0, b.length - 22);
		}, "truncated"));

	it("лишнее после конца — отказ", () => broken((b) => new Uint8Array([...b, 1, 2, 3]), "broken"));

	it("не пакет — отказ", async () => {
		const phone = new Device("phone01", "iPhone");
		await phone.engine.createPair("iPhone", PHRASE);
		const err = await phone.engine.open(bytesSource(new TextEncoder().encode("просто текст, а не пакет Ars Sync"))).catch((e) => e);
		expect((err as PackageError).code).toBe("format");
	});

	it("пакет чужой пары — отказ", async () => {
		const { pkg } = await paired();
		const stranger = new Device("x000001", "Чужой");
		await stranger.engine.createPair("Чужой", PHRASE);
		await expect(stranger.open(pkg)).rejects.toThrow(/другой пары/);
	});

	it("ключ из фразы: одна фраза и соль — один ключ, другая — другой", () => {
		const salt = new Uint8Array(16).fill(3);
		expect(deriveMaster("а б в", salt)).toEqual(deriveMaster(" А  Б  В ", salt));
		expect(deriveMaster("а б в", salt)).not.toEqual(deriveMaster("а б г", salt));
		expect(normalizePhrase("  Ёлка   ЗВЁЗДЫ ")).toBe("елка звезды");
	});
});
