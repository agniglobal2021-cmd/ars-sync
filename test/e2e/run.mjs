// Стенд «как в Obsidian»: два устройства — iPad (1180×820) и iPhone (390×844), каждое со своим хранилищем,
// настоящий плагин, пакеты между ними — как через AirDrop («Поделиться» → выбор файла в «Файлах»).
// Светлая и тёмная тема Ars Memoria. Запуск: npm run e2e. Снимки — в test/e2e/out/.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
let playwright;
try {
	playwright = require("playwright");
} catch {
	playwright = require("/opt/npm-tools/node_modules/playwright");
}
const { chromium } = playwright;

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const pageUrl = pathToFileURL(path.join(here, "page.html")).href;

// тема Ars Memoria: THEME_CSS, рядом в agniglobal2021-cmd/obsidian-theme или theme/ (в GitHub Actions)
const themeCandidates = [process.env.THEME_CSS, path.resolve(here, "../../theme/theme.css"), path.resolve(here, "../../../agniglobal2021-cmd/obsidian-theme/theme.css")].filter(Boolean);
const themeCss = themeCandidates.find((p) => fs.existsSync(p));
if (!themeCss) {
	if (process.env.CI) {
		console.error("Нет темы Ars Memoria (theme.css): THEME_CSS или theme/theme.css");
		process.exit(1);
	}
	console.warn("! тема Ars Memoria не найдена — проверка без неё");
}

const DEVICES = {
	ipad: { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
	iphone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const failures = [];
let passed = 0;
function check(cond, msg) {
	if (cond) passed++;
	else {
		failures.push(msg);
		console.log("  ✗ " + msg);
	}
}

const browser = await chromium.launch();

async function device(kind, theme) {
	const ctx = await browser.newContext(DEVICES[kind]);
	const page = await ctx.newPage();
	page.errors = [];
	page.on("pageerror", (e) => page.errors.push(String(e)));
	page.on("console", (m) => {
		if (m.type() === "error") page.errors.push(m.text());
	});
	await page.goto(`${pageUrl}?device=${kind}&theme=${theme}`);
	if (themeCss) await page.addStyleTag({ path: themeCss });
	await page.evaluate(() => h.start());
	page.kind = kind;
	page.theme = theme;
	return page;
}

const box = (page) => page.locator(".ars-sync");
const tap = (page, name) => box(page).getByRole("button", { name, exact: true }).first().click();
const see = (page, text, timeout = 15000) => box(page).getByText(text).first().waitFor({ timeout });
const shot = (page, name) => page.screenshot({ path: path.join(out, `${page.theme}-${page.kind}-${name}.png`) });

async function openAS(page) {
	await page.locator("#ribbon").getByRole("button", { name: "Ars Sync" }).click();
	await box(page).waitFor();
}
async function closeAS(page) {
	await page.evaluate(() => document.querySelectorAll(".modal-container").forEach((m) => m.remove()));
}

/** кнопки не ниже 44, окно в экране, ничего не вылезает вбок */
async function layout(page, label) {
	const r = await page.evaluate(() => {
		const modal = document.querySelector(".modal").getBoundingClientRect();
		const small = [...document.querySelectorAll(".ars-sync button")]
			.filter((b) => b.offsetParent)
			.map((b) => ({ t: b.textContent, h: b.getBoundingClientRect().height }))
			.filter((b) => b.h < 43.5);
		const c = document.querySelector(".ars-sync");
		const wide = [...c.querySelectorAll("*")].filter((e) => e.offsetParent && e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1).map((e) => e.className || e.tagName);
		return { inView: modal.left >= -1 && modal.right <= innerWidth + 1 && modal.top >= -1, small, wide: wide.slice(0, 3) };
	});
	check(r.inView, `${page.theme}/${page.kind} ${label}: окно в экране`);
	check(!r.small.length, `${page.theme}/${page.kind} ${label}: кнопки не ниже 44 (${JSON.stringify(r.small)})`);
	check(!r.wide.length, `${page.theme}/${page.kind} ${label}: ничего не вылезает вбок (${r.wide.join(", ")})`);
}

async function shareBytes(page) {
	await tap(page, "Поделиться");
	const s = await page.evaluate(() => h.shared());
	if (!s) throw new Error("«Поделиться» не отдало файл");
	return Buffer.from(s.b64, "base64");
}

async function pick(page, button, buf, name = "Ars Sync 11.12 14-05.arspack") {
	const [chooser] = await Promise.all([page.waitForEvent("filechooser"), tap(page, button)]);
	await chooser.setFiles({ name, mimeType: "application/octet-stream", buffer: buf });
}

const vault = (page) => page.evaluate(() => h.vault());
async function same(a, b, msg) {
	const x = await vault(a);
	const y = await vault(b);
	const diff = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]);
	check(!diff.length, `${msg}${diff.length ? ` (разное: ${diff.join(", ")})` : ""}`);
}
const text = (page, p) => page.evaluate((p) => h.text(p), p);
const PHRASE = "ashes raven star salt mercury sulfur moon";
const MAP = "%% карта %%\n- Путь воина\n\t- Тело\n\t\t- Сила\n\t\t- Бокс\n\t- Дух\n\t\t- Молитва\n";

async function scenario(theme) {
	console.log(`— тема ${theme === "dark" ? "тёмная" : "светлая"}`);
	const pad = await device("ipad", theme);
	const phone = await device("iphone", theme);

	// полмесяца писал только на iPad: iPhone отстал
	await phone.evaluate((MAP) => {
		h.seed("Заметки/Путь.md", "# Путь\n- тело\n");
		h.seed("Только на iPhone.md", "черновик\n");
		h.seed("Карты/Путь воина.md", MAP);
		h.seedBytes("06 Other/Archive/Files/Эскиз.png", [137, 80, 78, 71, 1, 2, 3]);
		h.seedBytes(".diary/2026-11-30.age", [1, 1, 1]);
	}, MAP);
	await pad.evaluate((MAP) => {
		h.seed("Заметки/Путь.md", "# Путь\n- тело\n- душа\n- дух\n");
		h.seed("Заметки/Новая.md", "новое на iPad\n");
		h.seed("Карты/Путь воина.md", MAP);
		h.seedBytes("06 Other/Archive/Files/Эскиз.png", [137, 80, 78, 71, 1, 2, 3]);
		h.seedBytes(".diary/2026-11-30.age", [1, 1, 1]);
		h.seedBytes(".diary/2026-12-10.age", [2, 2, 2]);
		h.seed(".obsidian/workspace-mobile.json", "{}");
	}, MAP);

	// 1. iPhone: «Создать пару» → опись
	await openAS(phone);
	await see(phone, "Это устройство ещё не в паре");
	await layout(phone, "не в паре");
	await shot(phone, "01-not-paired");
	await tap(phone, "Создать пару");
	await see(phone, "Имя этого устройства");
	check((await phone.locator(".ars-sync input[type=text]").first().inputValue()) === "iPhone", "имя по умолчанию — iPhone");
	await tap(phone, "Предложить фразу");
	const suggested = await phone.locator(".ars-sync-phrase").innerText();
	check(suggested.trim().split(/\s+/).length === 7, "«Предложить фразу» — 7 слов");
	await layout(phone, "создать пару");
	await shot(phone, "02-create-pair");
	await phone.locator(".ars-sync input.ars-sync-input").nth(1).fill(PHRASE);
	await tap(phone, "Создать пару");
	await see(phone, "Пара создана");
	check(!(await phone.evaluate(() => JSON.stringify(h.files()))).includes("phrase"), "фраза не лежит в файлах");
	const stateText = await phone.evaluate(() => h.text(".obsidian/plugins/ars-sync/state.json"));
	check(!stateText.includes(PHRASE.split(" ")[0]), "фразы нет в описи");
	check(!/"key"/.test(stateText), "ключа нет в описи");
	await tap(phone, "Отправить опись");
	await see(phone, "Опись готова");
	await layout(phone, "опись готова");
	await shot(phone, "03-inventory-ready");
	check((await phone.evaluate(() => h.outbox())).length === 1, "пакет лежит в «Исходящих»");
	const inv = await shareBytes(phone);
	check(!inv.toString("latin1").includes("Только"), "в описи не видно имён файлов");
	await tap(phone, "Готово");

	// 2. iPad: «Присоединиться к паре» → «Где свежее?» → «На iPad»
	await openAS(pad);
	await tap(pad, "Присоединиться к паре");
	await see(pad, "Присоединиться к паре");
	await pad.locator(".ars-sync input.ars-sync-input").nth(1).fill("ashes raven star salt mercury sulfur WRONG");
	await pick(pad, "Выбрать пакет в «Файлах»", inv);
	await see(pad, "Пакет не принят");
	await see(pad, "другая фраза");
	await shot(pad, "04-wrong-phrase");
	await closeAS(pad);
	await openAS(pad);
	await tap(pad, "Присоединиться к паре");
	await pad.locator(".ars-sync input.ars-sync-input").nth(1).fill("  Ashes raven star salt Mercury sulfur moon ");
	await layout(pad, "присоединиться");
	await pick(pad, "Выбрать пакет в «Файлах»", inv);
	await see(pad, "Где свежее?");
	const counts = await box(pad).innerText();
	check(/Совпадают\s*3/.test(counts), `совпадают 3 (${counts.replace(/\s+/g, " ").slice(0, 160)})`);
	check(/Отличаются\s*1/.test(counts), "отличается 1");
	check(/Только на iPad\s*2/.test(counts), "только на iPad — 2");
	check(/Только на iPhone\s*1/.test(counts), "только на iPhone — 1");
	await layout(pad, "где свежее");
	await shot(pad, "05-which-is-fresher");
	await tap(pad, "На iPad");
	await see(pad, "Первая сверка с iPhone");
	await see(pad, "Теперь ответь на iPhone");
	await layout(pad, "первая сверка");
	await shot(pad, "06-first-sync");
	await tap(pad, "Ответить");
	await see(pad, "Пакет готов");
	const r1 = await shareBytes(pad);
	await tap(pad, "Готово");

	// 3. iPhone: «Принять пакет» — стал как iPad, старое в «До сверки»
	await openAS(phone);
	await see(phone, "второе устройство ещё не ответило");
	await pick(phone, "Принять пакет", r1);
	await see(phone, "Приехало с iPad");
	await see(phone, "Отложены в «До сверки»");
	await layout(phone, "приехало");
	await shot(phone, "07-received");
	await same(pad, phone, "после первой сверки iPhone — как iPad");
	const fv = await vault(phone);
	check(!(await phone.evaluate(() => h.files())).includes(".obsidian/workspace-mobile.json"), "workspace не ездит");
	check(".diary/2026-12-10.age" in fv, "дневник .diary ездит");
	const aside = (await phone.evaluate(() => h.files())).filter((p) => p.startsWith("Ars Sync/До сверки/"));
	check(aside.length === 2, `в «До сверки» — 2 файла (${aside.join(", ")})`);
	await tap(phone, "Ответить");
	await see(phone, "Пакет готов");
	const ack = await shareBytes(phone);
	await tap(phone, "Готово");
	await openAS(pad);
	await pick(pad, "Принять пакет", ack);
	await see(pad, "Приехало с iPhone");
	await tap(pad, "Готово");

	// 4. правки на обоих: разные мысли карты — обе; одна строка заметки — спор в «Истории»
	await pad.evaluate((MAP) => {
		h.seed("Карты/Путь воина.md", MAP.replace("\t\t- Молитва", "\t\t- Молитва утром"));
		h.seed("Заметки/Путь.md", "# Путь\n- тело: бокс\n- душа\n- дух\n");
	}, MAP);
	await phone.evaluate((MAP) => {
		h.seed("Карты/Путь воина.md", MAP.replace("\t\t- Бокс", "\t\t- Бокс по вторникам"));
		h.seed("Заметки/Путь.md", "# Путь\n- тело: бег\n- душа\n- дух\n");
		h.seed("С iPhone.md", "с улицы\n");
	}, MAP);
	await openAS(phone);
	await see(phone, "Ждёт отправки: 3 правки");
	await layout(phone, "главный");
	await shot(phone, "08-main");
	await tap(phone, "Отправить правки");
	await see(phone, "Пакет готов");
	const p2 = await shareBytes(phone);
	await tap(phone, "Готово");
	await openAS(pad);
	await pick(pad, "Принять пакет", p2);
	await see(pad, "Приехало с iPhone");
	await see(pad, "Спорное");
	await layout(pad, "спорное");
	await shot(pad, "09-conflict");
	const map = await text(pad, "Карты/Путь воина.md");
	check(map.includes("Молитва утром") && map.includes("Бокс по вторникам"), "карта Mappa: обе правки");
	const note = await text(pad, "Заметки/Путь.md");
	check(note.includes("- тело: бег") !== note.includes("- тело: бокс"), "заметка: на месте одна версия строки — более поздняя");
	check(note.includes("- тело: бег"), "заметка: позднее (с iPhone) на месте");
	const hist = await text(pad, "Ars Sync/История слияний.md");
	check(!!hist && hist.includes("тело: бокс") && hist.includes("тело: бег"), "«История слияний»: обе версии видны");
	await tap(pad, "Открыть «Историю слияний»");
	check((await pad.evaluate(() => h.opened())).includes("Ars Sync/История слияний.md"), "«Открыть «Историю слияний»» открывает заметку");
	await openAS(pad);
	await tap(pad, "Отправить правки");
	await see(pad, "Пакет готов");
	const p3 = await shareBytes(pad);
	await tap(pad, "Готово");
	await openAS(phone);
	await pick(phone, "Принять пакет", p3);
	await see(phone, "Приехало с iPad");
	await tap(phone, "Готово");
	await same(pad, phone, "после обмена в обе стороны — одинаково");

	// 5. переименование на iPad, правка старого места на iPhone — без дубля
	await pad.evaluate(async () => {
		const f = h.app.vault.getAbstractFileByPath("Заметки/Новая.md");
		await h.app.vault.rename(f, "Заметки/Переименованная.md");
	});
	await phone.evaluate(() => h.seed("Заметки/Новая.md", "новое на iPad\nи с iPhone\n"));
	await openAS(pad);
	await tap(pad, "Отправить правки");
	await see(pad, "Пакет готов");
	const p4 = await shareBytes(pad);
	await tap(pad, "Готово");
	await openAS(phone);
	await pick(phone, "Принять пакет", p4);
	await see(phone, "Переименованы");
	await tap(phone, "Ответить");
	await see(phone, "Пакет готов");
	const p5 = await shareBytes(phone);
	await tap(phone, "Готово");
	await openAS(pad);
	await pick(pad, "Принять пакет", p5);
	await see(pad, "Приехало с iPhone");
	await tap(pad, "Готово");
	const names = Object.keys(await vault(pad)).filter((p) => p.startsWith("Заметки/"));
	check(JSON.stringify(names) === JSON.stringify(["Заметки/Переименованная.md", "Заметки/Путь.md"]), `переименование без дубля (${names.join(", ")})`);
	check((await text(pad, "Заметки/Переименованная.md")) === "новое на iPad\nи с iPhone\n", "правка со старого места — на новом");
	await same(pad, phone, "после переименования — одинаково");

	// 6. испорченный пакет — отказ, хранилище не тронуто; повтор — «Ничего нового»
	const before = await vault(phone);
	const bad = Buffer.from(p5);
	bad[Math.floor(bad.length / 2)] ^= 1;
	const bad2 = Buffer.from(p4);
	bad2[bad2.length - 30] ^= 1;
	await openAS(phone);
	await pick(phone, "Принять пакет", bad2);
	await see(phone, "Пакет не принят");
	await see(phone, "Хранилище не изменилось");
	await layout(phone, "отказ");
	await shot(phone, "10-rejected");
	check(JSON.stringify(await vault(phone)) === JSON.stringify(before), "испорченный пакет ничего не изменил");
	await closeAS(phone);
	await openAS(phone);
	await pick(phone, "Принять пакет", p4);
	await see(phone, "Ничего нового");
	check(JSON.stringify(await vault(phone)) === JSON.stringify(before), "повторный пакет ничего не изменил");
	await closeAS(phone);

	// 7. пакет во «Входящих» — находится сам
	await pad.evaluate(() => h.seed("Заметки/Путь.md", "# Путь\n- тело: бокс\n- душа\n- дух\n- разум\n"));
	await openAS(pad);
	await tap(pad, "Отправить правки");
	await see(pad, "Пакет готов");
	const p6 = await shareBytes(pad);
	await tap(pad, "Готово");
	await phone.evaluate((b) => h.seedBytes("Ars Sync/Входящие/Ars Sync 11.12 15-00.arspack", b), [...p6]);
	await openAS(phone);
	await see(phone, "Во «Входящих»:");
	await phone.evaluate((on) => h.setLiveSync(on), true);
	await closeAS(phone);
	await openAS(phone);
	await see(phone, "LiveSync включён");
	await layout(phone, "входящие");
	await shot(phone, "11-inbox");
	await box(phone).locator(".ars-sync-inbox").getByRole("button", { name: "Принять" }).click();
	await see(phone, "Приехало с iPad");
	check((await text(phone, "Заметки/Путь.md")).includes("- разум"), "пакет из «Входящих» принят");
	check(!(await phone.evaluate(() => h.files())).some((p) => p.startsWith("Ars Sync/Входящие/") && p.endsWith(".arspack")), "принятый пакет убран из «Входящих»");
	await closeAS(phone);

	// 8. настройки
	const settings = await phone.evaluate(() => h.settings());
	check(settings.includes("Имя этого устройства") && settings.includes("Настройки Obsidian") && settings.includes("Забыть пару"), "настройки: имя, .obsidian, забыть пару");

	// 9. «Забыть пару» на iPhone и снова в пару: iPad не считает его пакеты старыми
	await phone.evaluate(() => {
		const b = [...document.querySelectorAll(".vertical-tab-content button")].find((x) => x.textContent === "Забыть пару");
		b.click();
	});
	await phone.waitForFunction(() => [...document.querySelectorAll(".vertical-tab-content button")].some((x) => x.textContent.startsWith("Точно забыть")));
	await phone.evaluate(() => [...document.querySelectorAll(".vertical-tab-content button")].find((x) => x.textContent.startsWith("Точно забыть")).click());
	await phone.waitForFunction(() => window.notices.some((n) => n.includes("пара забыта")));
	await phone.evaluate(() => document.querySelector(".vertical-tab-content").remove());
	await openAS(pad);
	await box(pad).locator("summary").click();
	await tap(pad, "Отправить опись (сверка заново)");
	await see(pad, "Опись готова");
	const inv2 = await shareBytes(pad);
	await tap(pad, "Готово");
	await openAS(phone);
	await see(phone, "Это устройство ещё не в паре");
	await tap(phone, "Присоединиться к паре");
	await phone.locator(".ars-sync input.ars-sync-input").nth(1).fill(PHRASE);
	await pick(phone, "Выбрать пакет в «Файлах»", inv2);
	await see(phone, "Первая сверка с iPad");
	await tap(phone, "Ответить");
	await see(phone, "Пакет готов");
	const back = await shareBytes(phone);
	await tap(phone, "Готово");
	await openAS(pad);
	await pick(pad, "Принять пакет", back);
	await see(pad, "Приехало с iPhone");
	check(!(await box(pad).innerText()).includes("старее"), "после «Забыть пару» и снова в пару пакеты iPhone не старые");
	await tap(pad, "Готово");
	await pad.evaluate(() => h.seed("Заметки/Путь.md", "# Путь\n- после новой пары\n"));
	await openAS(pad);
	await tap(pad, "Отправить правки");
	await see(pad, "Пакет готов");
	const p7 = await shareBytes(pad);
	await tap(pad, "Готово");
	await openAS(phone);
	await pick(phone, "Принять пакет", p7);
	await see(phone, "Приехало с iPad");
	check((await text(phone, "Заметки/Путь.md")) === "# Путь\n- после новой пары\n", "после новой пары правки ездят");
	await closeAS(phone);

	for (const p of [pad, phone]) check(!p.errors.length, `${theme}/${p.kind}: без ошибок в консоли (${p.errors.slice(0, 2).join(" | ")})`);
	await pad.context().close();
	await phone.context().close();
}

await scenario("light");
await scenario("dark");
await browser.close();

console.log(`\n${passed} проверок прошло, ${failures.length} не прошло. Снимки — test/e2e/out/`);
if (failures.length) {
	for (const f of failures) console.log("  ✗ " + f);
	process.exit(1);
}
