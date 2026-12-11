// Окно Ars Sync: пара, «Отправить правки», «Принять пакет», «Где свежее?», «Приехало».
// Одно окно, внутри — экраны. Все кнопки не ниже 44 точек (styles.css).

import { App, Modal, Platform, TFile } from "obsidian";
import type { Choice, Opened, Report } from "../core/engine";
import { SyncError } from "../core/engine";
import { PackageError, Source } from "../core/package";
import { HISTORY, OUTBOX } from "../core/paths";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { blobSource, formatSize, OutboxSink, packageName, vaultSource } from "./io";
import type ArsSyncPlugin from "../main";

export function plural(n: number, one: string, few: string, many: string): string {
	const m10 = n % 10;
	const m100 = n % 100;
	if (m10 === 1 && m100 !== 11) return one;
	if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
	return many;
}
const files = (n: number) => `${n} ${plural(n, "файл", "файла", "файлов")}`;

/** 7 случайных слов (английский список BIP39, 2048 слов): 77 бит */
export function suggestPhrase(): string {
	const n = new Uint16Array(7);
	crypto.getRandomValues(n);
	return Array.from(n, (x) => wordlist[x % 2048]).join(" ");
}

export const thisDevice = () => (Platform.isPhone ? "iPhone" : Platform.isTablet ? "iPad" : "Компьютер");

function ago(ms?: number): string {
	if (!ms) return "ещё не было";
	const d = new Date(ms);
	const now = new Date();
	const time = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
	const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	if (ms >= day) return `сегодня в ${time}`;
	if (ms >= day - 86_400_000) return `вчера в ${time}`;
	return `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" })} в ${time}`;
}

const pause = () => new Promise((r) => setTimeout(r, 30));

function errorText(e: unknown): string {
	if (e instanceof SyncError || e instanceof PackageError) return e.message;
	console.error("Ars Sync", e);
	return `Не получилось: ${e instanceof Error ? e.message : String(e)}`;
}

export class ArsSyncModal extends Modal {

	constructor(
		app: App,
		private plugin: ArsSyncPlugin,
		private start: "main" | "send" | "receive" | "inventory" = "main",
	) {
		super(app);
	}

	private get engine() {
		return this.plugin.engine;
	}

	onOpen() {
		this.modalEl.addClass("ars-sync-modal");
		this.titleEl.setText("Ars Sync");
		this.contentEl.addClass("ars-sync");
		if (this.start === "send" && this.engine.paired) void this.send();
		else if (this.start === "inventory" && this.engine.paired) void this.send("inventory");
		else void this.main();
	}

	onClose() {
		this.engine.onProgress = null;
		this.contentEl.empty();
	}

	private screen(title?: string): HTMLElement {
		const c = this.contentEl;
		c.empty();
		if (title) c.createEl("h3", { cls: "ars-sync-h", text: title });
		return c;
	}

	private button(parent: HTMLElement, text: string, cta: boolean, onClick: (b: HTMLButtonElement) => void): HTMLButtonElement {
		const b = parent.createEl("button", { cls: `ars-sync-btn${cta ? " mod-cta" : ""}`, text });
		b.addEventListener("click", () => onClick(b));
		return b;
	}

	private busy(text: string): HTMLElement {
		const c = this.screen();
		const el = c.createDiv({ cls: "ars-sync-busy", text });
		// первая сверка большого хранилища долгая: видно, сколько файлов проверено
		this.engine.onProgress = (done, total) => {
			if (el.isConnected) el.setText(`${text} Проверено файлов: ${done} из ${total}.`);
		};
		return el;
	}

	private error(parent: HTMLElement, text: string) {
		parent.querySelector(".ars-sync-error")?.remove();
		parent.createDiv({ cls: "ars-sync-error", text });
	}

	// ── главный экран ──

	async main() {
		if (!this.engine.paired) return this.unpaired();
		this.busy("Проверяю правки…");
		await pause();
		try {
			await this.engine.scan();
			await this.engine.save();
		} catch (e) {
			console.error("Ars Sync: сверка", e);
		}
		const c = this.screen();
		const st = this.engine.st;
		const status = c.createDiv("ars-sync-status");
		const who = status.createDiv("ars-sync-line");
		who.createEl("b", { text: this.engine.name || thisDevice() });
		if (st.peer) {
			who.appendText(" · пара с ");
			who.createEl("b", { text: st.peer.name });
		} else who.appendText(" · второе устройство ещё не ответило");
		const synced = !!st.peer?.synced;
		const n = this.engine.pending();
		status.createDiv({
			cls: "ars-sync-line ars-sync-muted",
			text: synced ? (n ? `Ждёт отправки: ${n} ${plural(n, "правка", "правки", "правок")}` : "Новых правок нет") : `Первая сверка: опись — ${files(n)}, без содержимого`,
		});
		status.createDiv({ cls: "ars-sync-line ars-sync-muted", text: `Отправлено: ${ago(st.lastSent)} · принято: ${ago(st.lastReceived)}` });

		const actions = c.createDiv("ars-sync-actions");
		this.button(actions, synced ? "Отправить правки" : "Отправить опись", true, () => void this.send());
		this.button(actions, "Принять пакет", false, () => this.pick());

		await this.inboxList(c);

		if (this.plugin.liveSyncOn())
			c.createDiv({
				cls: "ars-sync-note",
				text: "LiveSync включён. Пакет лучше принимать, когда LiveSync не синхронизирует; одинаковые правки он потом склеит сам.",
			});
		if (synced) {
			const more = c.createEl("details", { cls: "ars-sync-more" });
			more.createEl("summary", { text: "Ещё" });
			more.createDiv({ cls: "ars-sync-muted", text: "Опись — список всех файлов с отпечатками, без содержимого. По ней другое устройство увидит, чего у него не хватает, и попросит это в ответном пакете." });
			this.button(more, "Отправить опись (сверка заново)", false, () => void this.send("inventory"));
		}
	}

	private async inboxList(c: HTMLElement, join?: () => { name: string; phrase: string } | null) {
		const found = await this.plugin.inbox();
		if (!found.length) return;
		const box = c.createDiv("ars-sync-inbox");
		box.createDiv({ cls: "ars-sync-line", text: "Во «Входящих»:" });
		for (const p of found) {
			const row = box.createDiv("ars-sync-row");
			row.createSpan({ cls: "ars-sync-name", text: p.slice(p.lastIndexOf("/") + 1) });
			this.button(row, "Принять", false, () => {
				const j = join?.();
				if (join && !j) return;
				void (async () => this.receive(await vaultSource(this.app, p), p, j ?? undefined))();
			});
		}
	}

	// ── пара ──

	private unpaired() {
		const c = this.screen("Это устройство ещё не в паре");
		c.createDiv({ cls: "ars-sync-p", text: "Пара — два устройства с одной фразой. Создай пару там, где записи старее: оно первым отправит опись. На втором устройстве — «Присоединиться к паре»." });
		if (this.engine.wasReset) c.createDiv({ cls: "ars-sync-note", text: "Хранилище скопировано с другого устройства, поэтому пару здесь надо создать заново." });
		const actions = c.createDiv("ars-sync-actions");
		this.button(actions, "Создать пару", true, () => this.create());
		this.button(actions, "Присоединиться к паре", false, () => void this.join());
	}

	private fields(c: HTMLElement) {
		const nameRow = c.createDiv("ars-sync-field");
		nameRow.createEl("label", { text: "Имя этого устройства" });
		const name = nameRow.createEl("input", { cls: "ars-sync-input", type: "text", value: this.engine.name || thisDevice() }) as HTMLInputElement;
		const phraseRow = c.createDiv("ars-sync-field");
		phraseRow.createEl("label", { text: "Фраза" });
		const line = phraseRow.createDiv("ars-sync-row");
		const phrase = line.createEl("input", { cls: "ars-sync-input", type: "password", attr: { autocomplete: "off", autocapitalize: "none", spellcheck: "false" } }) as HTMLInputElement;
		this.button(line, "Показать", false, (b) => {
			const show = phrase.type === "password";
			phrase.type = show ? "text" : "password";
			b.setText(show ? "Скрыть" : "Показать");
		});
		return { name, phrase, phraseRow };
	}

	private create() {
		const c = this.screen("Создать пару");
		const { name, phrase, phraseRow } = this.fields(c);
		const words = phraseRow.createDiv("ars-sync-words");
		this.button(c.createDiv("ars-sync-actions"), "Предложить фразу", false, () => {
			const p = suggestPhrase();
			phrase.value = p;
			phrase.type = "text";
			words.empty();
			words.createDiv({ cls: "ars-sync-muted", text: "Запиши эти слова на бумагу — на втором устройстве введёшь их сам:" });
			words.createDiv({ cls: "ars-sync-phrase", text: p });
		});
		c.createDiv({ cls: "ars-sync-muted", text: "Фраза — ключ пары. Её не сохраняет ни Obsidian, ни Ars Sync: из неё получается ключ, а он хранится только в Obsidian на этом устройстве. Регистр, «ё» и лишние пробелы не важны." });
		const go = this.button(c.createDiv("ars-sync-actions"), "Создать пару", true, () => {
			if (!name.value.trim()) return this.error(c, "Напиши имя устройства, например «iPhone».");
			if (phrase.value.trim().split(/\s+/).length < 4) return this.error(c, "Фраза короткая: нужно хотя бы 4 слова, лучше 6–7. Можно нажать «Предложить фразу».");
			go.disabled = true;
			void (async () => {
				this.busy("Считаю ключ из фразы…");
				await pause();
				try {
					await this.engine.createPair(name.value, phrase.value);
				} catch (e) {
					this.create();
					return this.error(this.contentEl, errorText(e));
				}
				const d = this.screen("Пара создана");
				d.createDiv({ cls: "ars-sync-p", text: "Теперь отправь опись на второе устройство. Она маленькая: только список файлов, без содержимого. Там: Ars Sync → «Присоединиться к паре» → та же фраза → выбрать этот пакет." });
				this.button(d.createDiv("ars-sync-actions"), "Отправить опись", true, () => void this.send("inventory"));
			})();
		});
	}

	private async join() {
		const c = this.screen("Присоединиться к паре");
		c.createDiv({ cls: "ars-sync-p", text: "Нужен первый пакет — опись с устройства, где создали пару, и та же фраза." });
		const { name, phrase } = this.fields(c);
		const read = () => {
			if (!name.value.trim()) {
				this.error(c, "Напиши имя устройства, например «iPad».");
				return null;
			}
			if (!phrase.value.trim()) {
				this.error(c, "Введи фразу — ту же, что на первом устройстве.");
				return null;
			}
			return { name: name.value, phrase: phrase.value };
		};
		const actions = c.createDiv("ars-sync-actions");
		this.button(actions, "Выбрать пакет в «Файлах»", true, () => {
			const j = read();
			if (j) this.pick(j);
		});
		c.createDiv({ cls: "ars-sync-muted", text: "AirDrop обычно кладёт пакет в «Файлы» → «Загрузки»." });
		await this.inboxList(c, read);
	}

	// ── отправка ──

	async send(kind?: "changes" | "inventory") {
		this.busy(kind === "inventory" || !this.engine.st.peer?.synced ? "Собираю опись…" : "Собираю пакет…");
		await pause();
		let sink: OutboxSink | null = null;
		let res;
		const name = packageName();
		try {
			sink = await this.plugin.outbox(name);
			res = await this.engine.build(sink, kind ?? this.engine.nextKind);
			await sink.close();
		} catch (e) {
			// недособранный пакет не оставлять в «Исходящих»: его бы отправили по ошибке
			if (sink) await this.plugin.removeFile(sink.path).catch(() => undefined);
			const c = this.screen();
			this.error(c, errorText(e));
			this.button(c.createDiv("ars-sync-actions"), "Назад", false, () => void this.main());
			return;
		}
		const c = this.screen(res.kind === "inventory" ? "Опись готова" : "Пакет готов");
		c.createDiv({
			cls: "ars-sync-p",
			text:
				res.kind === "inventory"
					? `${files(res.files)} без содержимого, ${formatSize(res.bytes)}.`
					: res.files
						? `${res.files} ${plural(res.files, "запись", "записи", "записей")}, с содержимым — ${files(res.withContent)}, ${formatSize(res.bytes)}.`
						: `Новых правок нет — в пакете только квитанция, ${formatSize(res.bytes)}.`,
		});
		const file = sink!.file(name);
		const actions = c.createDiv("ars-sync-actions");
		const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
		const canShare = !!file && typeof nav.share === "function" && (!nav.canShare || nav.canShare({ files: [file] }));
		if (canShare && file)
			this.button(actions, "Поделиться", true, () => {
				// iOS открывает «Поделиться» только сразу после касания — поэтому отдельная кнопка
				nav.share({ files: [file], title: name }).catch((e: unknown) => {
					if ((e as Error)?.name !== "AbortError") this.error(c, "«Поделиться» не открылось. Пакет лежит в «Файлах» — путь ниже.");
				});
			});
		c.createDiv({ cls: "ars-sync-p", text: "AirDrop → другое устройство. Там: Ars Sync → «Принять пакет»." });
		const where = c.createDiv({ cls: "ars-sync-muted" });
		where.setText(
			`${canShare ? "Если «Поделиться» не открылось" : "Пакет большой для «Поделиться»"}: «Файлы» → ${Platform.isPhone ? "На iPhone" : "На iPad"} → Obsidian → ${this.app.vault.getName()} → ${OUTBOX.replace("/", " → ")} → долгое касание по «${name}» → «Поделиться» → AirDrop.`,
		);
		this.button(c.createDiv("ars-sync-actions"), "Готово", false, () => this.close());
	}

	// ── приём ──

	/** выбор пакета в «Файлах» — в том же касании, иначе iOS не откроет */
	pick(join?: { name: string; phrase: string }) {
		// окно выбора закрыли без файла, а «cancel» старый WebView не прислал — убрать прежнее поле
		document.querySelectorAll("input.ars-sync-picker").forEach((x) => x.remove());
		const input = document.createElement("input");
		input.type = "file";
		input.className = "ars-sync-picker";
		// без фильтра по типу: iOS не знает .arspack и сделал бы файл серым
		input.setAttribute("aria-hidden", "true");
		// не display:none — так же, как выбор файла в Mappa, который работает на iPad
		input.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
		document.body.appendChild(input);
		const done = () => window.setTimeout(() => input.remove(), 0);
		input.addEventListener(
			"change",
			() => {
				const f = input.files?.[0];
				done();
				if (f) void this.receive(blobSource(f), null, join);
			},
			{ once: true },
		);
		input.addEventListener("cancel", done, { once: true });
		input.click();
	}

	async receive(src: Source, inboxPath: string | null, join?: { name: string; phrase: string }) {
		this.busy(join ? "Открываю пакет и считаю ключ…" : "Открываю пакет…");
		await pause();
		let opened: Opened;
		try {
			opened = await this.engine.open(src, join);
		} catch (e) {
			const c = this.screen("Пакет не принят");
			this.error(c, errorText(e));
			c.createDiv({ cls: "ars-sync-muted", text: "Хранилище не изменилось." });
			if (e instanceof SyncError && e.code === "needjoin") this.button(c.createDiv("ars-sync-actions"), "Присоединиться к паре", true, () => void this.join());
			else this.button(c.createDiv("ars-sync-actions"), "Назад", false, () => void this.main());
			return;
		}
		if (opened.repeat || opened.old) {
			await this.engine.apply(opened);
			if (inboxPath) await this.plugin.removeFile(inboxPath);
			const c = this.screen("Ничего нового");
			c.createDiv({ cls: "ars-sync-p", text: opened.repeat ? "Этот пакет уже принят — повтор ничего не меняет." : "Этот пакет старее уже принятого — всё из него уже здесь." });
			this.button(c.createDiv("ars-sync-actions"), "Готово", false, () => this.close());
			return;
		}
		const f = opened.first;
		if (f && f.differ.length + f.onlyHere.length + f.onlyThere.length > 0) return this.choose(opened, inboxPath);
		await this.applyAndReport(opened, inboxPath);
	}

	private choose(opened: Opened, inboxPath: string | null) {
		const f = opened.first!;
		const here = this.engine.name || thisDevice();
		const there = opened.manifest.from.name;
		const c = this.screen("Где свежее?");
		c.createDiv({ cls: "ars-sync-p", text: `Копии ещё ни разу не сверялись, поэтому Ars Sync спрашивает один раз.` });
		const counts = c.createDiv("ars-sync-counts");
		const row = (label: string, n: number) => {
			const r = counts.createDiv("ars-sync-row");
			r.createSpan({ text: label });
			r.createEl("b", { text: String(n) });
		};
		row("Совпадают", f.same);
		row("Отличаются", f.differ.length);
		row(`Только на ${here}`, f.onlyHere.length);
		row(`Только на ${there}`, f.onlyThere.length);
		const opt = (choice: Choice, title: string, desc: string, cta = false) => {
			const box = c.createDiv("ars-sync-choice");
			this.button(box, title, cta, () => void this.applyAndReport(opened, inboxPath, choice));
			box.createDiv({ cls: "ars-sync-muted", text: desc });
		};
		opt("here", `На ${here}`, `Всё, что отличается, станет как здесь. На ${there} прежнее и то, чего здесь нет, уйдёт в «До сверки».`, true);
		opt("there", `На ${there}`, `Здесь станет как на ${there}: недостающее приедет следующим пакетом оттуда. То, чего на ${there} нет, уйдёт здесь в «До сверки».`);
		opt("newer", "По каждому файлу", "Где правили позже. Файлы, которые есть только на одном устройстве, будут на обоих.");
		c.createDiv({ cls: "ars-sync-note", text: "Ничего не пропадает: заменённое и убранное ложится в «Ars Sync/До сверки»." });
	}

	private async applyAndReport(opened: Opened, inboxPath: string | null, choice?: Choice) {
		this.busy("Принимаю правки…");
		await pause();
		let report: Report;
		try {
			report = await this.engine.apply(opened, choice);
		} catch (e) {
			const c = this.screen("Не всё принято");
			this.error(c, errorText(e));
			this.button(c.createDiv("ars-sync-actions"), "Назад", false, () => void this.main());
			return;
		}
		if (inboxPath) await this.plugin.removeFile(inboxPath);
		this.report(report);
	}

	report(r: Report) {
		const c = this.screen(r.first ? `Первая сверка с ${r.from}` : `Приехало с ${r.from}`);
		const list = (title: string, paths: string[], note?: string) => {
			if (!paths.length) return;
			const box = c.createDiv("ars-sync-group");
			box.createDiv({ cls: "ars-sync-line", text: `${title}: ${paths.length}` });
			if (note) box.createDiv({ cls: "ars-sync-muted", text: note });
			const ul = box.createEl("ul", { cls: "ars-sync-list" });
			for (const p of paths.slice(0, 50)) {
				const li = ul.createEl("li");
				const a = li.createEl("a", { cls: "ars-sync-file", text: p.replace(/\.md$/, "") });
				a.addEventListener("click", () => this.openFile(p));
			}
			if (paths.length > 50) ul.createEl("li", { cls: "ars-sync-muted", text: `… и ещё ${paths.length - 50}` });
		};
		const nothing =
			!r.added.length && !r.updated.length && !r.merged.length && !r.deleted.length && !r.renamed.length && !r.aside.length && !r.copies.length && !r.kept.length && !r.waiting.length;
		if (r.first) c.createDiv({ cls: "ars-sync-p", text: `Совпадало: ${files(r.same)}.` });
		if (nothing && !r.first) c.createDiv({ cls: "ars-sync-p", text: "Ничего нового — всё уже было здесь." });
		list("Новые", r.added);
		list("Изменены", r.updated);
		list("Слиты", r.merged.filter((p) => !r.conflicts.includes(p)), "Правки с обоих устройств — обе в файле.");
		if (r.conflicts.length) {
			list("Спорное", r.conflicts, "Одно место поправлено по-разному: в файле — более поздняя правка, другая — в «Истории слияний».");
			this.button(c.createDiv("ars-sync-actions"), "Открыть «Историю слияний»", false, () => this.openFile(HISTORY));
		}
		list(
			"Переименованы",
			r.renamed.map((x) => x.to),
		);
		list("Удалены", r.deleted, "Ушли в корзину по настройке Obsidian «Удалённые файлы».");
		list("Копии рядом", r.copies, "Файл изменён на обоих: на месте — более поздний, другой — копией рядом.");
		list("Оставлены", r.kept, `Удалены на ${r.from}, но поправлены здесь — правка побеждает.`);
		list("Отложены в «До сверки»", r.aside, r.asideDir ? `Лежат в «${r.asideDir}». Ничего не удалено.` : undefined);
		if (r.waiting.length) list(`Ждём с ${r.from}`, r.waiting, `Нажми «Ответить» — ${r.from} пришлёт их следующим пакетом.`);
		if (this.plugin.fs.bigWrites.length) {
			c.createDiv({ cls: "ars-sync-note", text: `Большие файлы записаны мимо указателя Obsidian. Если какого-то не видно, перезапусти Obsidian: ${this.plugin.fs.bigWrites.join(", ")}` });
			this.plugin.fs.bigWrites = [];
		}
		if (r.first) c.createDiv({ cls: "ars-sync-note", text: `Теперь ответь на ${r.from}: без ответа там не узнают о сверке.` });
		const actions = c.createDiv("ars-sync-actions");
		this.button(actions, "Ответить", r.first || r.waiting.length > 0, () => void this.send());
		this.button(actions, "Готово", false, () => this.close());
	}

	private openFile(path: string) {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (f instanceof TFile) {
			void this.app.workspace.getLeaf(false).openFile(f);
			this.close();
		}
	}
}

