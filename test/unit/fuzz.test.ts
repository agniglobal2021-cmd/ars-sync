// Случайные правки на двух «устройствах» с обменом в случайном порядке (пакеты теряются, приходят дважды
// и с опозданием). В конце — обмен до тишины: хранилища одинаковые, и ни одна написанная строка не пропала.

import { describe, expect, it } from "vitest";
import { Device, pair, send, settle } from "./helpers";
import { fromUtf8 } from "../../src/core/bytes";

function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const NAMES = ["Заметки/А.md", "Заметки/Б.md", "В.md", "Карты/Г.md", "Daily/11 декабря.md", "Д.md"];
const BINS = ["Files/1.png", "Files/2.pdf"];

async function run(seed: number, withDeletes: boolean) {
	const rand = rng(seed);
	const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
	const pad = new Device("pad0001", "iPad");
	const phone = new Device("phone01", "iPhone");
	pad.write("Заметки/А.md", "# А\n- начало\n");
	await pair(pad, phone);
	const tokens = new Set<string>();
	let n = 0;
	const notes = (d: Device) => [...d.fs.files.keys()].filter((p) => p.endsWith(".md") && !p.startsWith("Ars Sync/") && !p.startsWith(".obsidian/"));
	const old: { from: Device; to: Device; pkg: Uint8Array }[] = [];
	const deleted = new Set<string>();
	for (let step = 0; step < 40; step++) {
		const d = rand() < 0.5 ? pad : phone;
		const other = d === pad ? phone : pad;
		const op = rand();
		const list = notes(d);
		if (op < 0.35 && list.length) {
			// новая строка в случайное место
			const p = pick(list);
			const lines = d.read(p)!.split("\n");
			const tok = `- т${seed}x${n++}`;
			tokens.add(tok);
			lines.splice(1 + Math.floor(rand() * Math.max(1, lines.length - 1)), 0, tok);
			d.write(p, lines.join("\n"));
		} else if (op < 0.5 && list.length) {
			// поправить строку: дописать в конец (метка остаётся началом строки)
			const p = pick(list);
			const lines = d.read(p)!.split("\n");
			const i = lines.findIndex((l) => l.startsWith("- т"));
			if (i >= 0) {
				lines[i] += ` правка${n++}`;
				d.write(p, lines.join("\n"));
			}
		} else if (op < 0.62) {
			// новая заметка (имена повторяются — одно имя на обоих)
			const p = pick(NAMES);
			if (!d.fs.files.has(p)) {
				const tok = `- т${seed}x${n++}`;
				tokens.add(tok);
				d.write(p, `# ${p}\n${tok}\n`);
			}
		} else if (op < 0.7 && list.length) {
			// переименовать
			const p = pick(list);
			const to = pick(NAMES);
			if (!d.fs.files.has(to)) {
				await d.fs.move(p, to);
				if (rand() < 0.5) d.engine.hintRename(p, to);
			}
		} else if (op < 0.76) {
			d.write(pick(BINS), new Uint8Array([Math.floor(rand() * 256), n++ % 256]));
		} else if (op < 0.8 && withDeletes && list.length) {
			const p = pick(list);
			for (const l of d.read(p)!.split("\n")) deleted.add(l);
			d.fs.files.delete(p);
		} else {
			// обмен: дошёл, потерялся или придёт потом
			const pkg = await d.pack();
			const fate = rand();
			if (fate < 0.7) await other.receive(pkg);
			else if (fate < 0.85) old.push({ from: d, to: other, pkg });
			if (rand() < 0.2 && old.length) {
				const o = old.shift()!;
				await o.to.receive(o.pkg);
			}
		}
	}
	for (const o of old) await o.to.receive(o.pkg);
	await settle(pad, phone);
	await settle(pad, phone);
	if (JSON.stringify(pad.vault()) !== JSON.stringify(phone.vault())) {
		const a = pad.vault(), b = phone.vault();
		for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) console.log("DIFF", seed, k, JSON.stringify(a[k]), "|", JSON.stringify(b[k]), JSON.stringify(pad.engine.st.index[k]), JSON.stringify(phone.engine.st.index[k]));
		console.log("PAD pending", pad.engine.pending(), "PHONE pending", phone.engine.pending(), JSON.stringify(pad.engine.st.need), JSON.stringify(phone.engine.st.need));
	}
	expect(pad.vault(), `хранилища разошлись (seed ${seed})`).toEqual(phone.vault());
	const all = Object.values(pad.vault()).join("\n");
	for (const tok of tokens) {
		if (withDeletes) continue;
		expect(all, `строка «${tok}» пропала (seed ${seed})`).toContain(tok);
	}
	// служебное не ездит
	expect(Object.keys(pad.vault()).some((p) => p.endsWith(".arspack"))).toBe(false);
	return { pad, phone };
}

describe("случайные правки на двух устройствах", () => {
	it("без удалений: хранилища сходятся, ни одна строка не пропала", async () => {
		for (let seed = 1; seed <= 25; seed++) await run(seed, false);
	}, 240_000);

	it("с удалениями: хранилища сходятся", async () => {
		for (let seed = 101; seed <= 120; seed++) await run(seed, true);
	}, 240_000);

	it("после тишины пакет пустой и ничего не меняет", async () => {
		const { pad, phone } = await run(7, false);
		const before = phone.vault();
		const r = await send(pad, phone);
		expect(r.updated.length + r.added.length + r.merged.length).toBe(0);
		expect(phone.vault()).toEqual(before);
		expect(fromUtf8(new Uint8Array(0))).toBe("");
	});
});
