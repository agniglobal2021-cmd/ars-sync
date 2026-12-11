// Ars Sync — синхронизация хранилища между iPad и iPhone без серверов: зашифрованные пакеты правок через AirDrop.
// Ядро — src/core (без Obsidian), здесь — окна, команды, настройки и файлы Obsidian.

import { Notice, Plugin, PluginSettingTab, Setting, TFile, App } from "obsidian";
import { Engine } from "./core/engine";
import { INBOX, OUTBOX, PACKAGE_EXT } from "./core/paths";
import { deviceId, ObsidianKeys } from "./obsidian/keys";
import { OutboxSink } from "./obsidian/io";
import { VaultFs } from "./obsidian/vaultfs";
import { ArsSyncModal, thisDevice } from "./obsidian/ui";
import css from "../styles.css";

interface Settings {
	/** ездят ли настройки Obsidian (`.obsidian`) */
	syncConfig: boolean;
}

const DEFAULTS: Settings = { syncConfig: false };

export default class ArsSyncPlugin extends Plugin {
	settings: Settings = { ...DEFAULTS };
	engine!: Engine;
	fs!: VaultFs;
	private ready: Promise<void> | null = null;
	private styleEl: HTMLStyleElement | null = null;

	async onload() {
		this.settings = { ...DEFAULTS, ...((await this.loadData()) as Partial<Settings> | null) };
		this.injectStyles();
		const configDir = this.app.vault.configDir;
		this.fs = new VaultFs(this.app, (name) => name !== configDir || this.settings.syncConfig);
		this.engine = new Engine({
			fs: this.fs,
			dir: this.manifest.dir ?? `${configDir}/plugins/${this.manifest.id}`,
			rules: () => ({ configDir, syncConfig: this.settings.syncConfig }),
			deviceId: deviceId(this.app),
			keys: new ObsidianKeys(this.app),
		});

		this.addRibbonIcon("arrow-left-right", "Ars Sync", () => void this.openModal());
		this.addCommand({ id: "open", name: "Открыть", callback: () => void this.openModal() });
		this.addCommand({ id: "send", name: "Отправить правки", callback: () => void this.openModal("send") });
		this.addCommand({ id: "receive", name: "Принять пакет", callback: () => void this.openModal("receive") });
		this.addCommand({ id: "inventory", name: "Отправить опись", callback: () => void this.openModal("inventory") });
		this.registerObsidianProtocolHandler("ars-sync", () => void this.openModal());
		this.addSettingTab(new ArsSyncSettings(this.app, this));

		// подсказка о переименованиях: файл узнаётся на новом месте точно, а не по отпечатку
		this.registerEvent(
			this.app.vault.on("rename", (f, old) => {
				if (f instanceof TFile) this.engine.hintRename(old, f.path);
			}),
		);

		this.app.workspace.onLayoutReady(() => {
			void this.load_().then(async () => {
				if (this.engine.paired && (await this.inbox()).length)
					new Notice("Ars Sync: во «Входящих» есть пакет. Открой Ars Sync и нажми «Принять».", 10000);
			});
		});
	}

	onunload() {
		this.styleEl?.remove();
	}

	/** ядро читает опись один раз; до этого окна ждут */
	load_(): Promise<void> {
		this.ready ??= this.engine.load().catch((e) => console.error("Ars Sync: опись", e));
		return this.ready;
	}

	private injectStyles() {
		// стили внутри main.js: старый styles.css на устройстве не мешает
		this.styleEl = document.head.createEl("style", { attr: { id: "ars-sync-styles" } });
		this.styleEl.textContent = css;
	}

	async openModal(start: "main" | "send" | "receive" | "inventory" = "main") {
		await this.load_();
		const m = new ArsSyncModal(this.app, this, start === "receive" ? "main" : start);
		m.open();
		if (start === "receive" && this.engine.paired) m.pick();
	}

	liveSyncOn(): boolean {
		const plugins = (this.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins;
		return !!plugins?.enabledPlugins?.has?.("obsidian-livesync");
	}

	/** пакеты во «Входящих» */
	async inbox(): Promise<string[]> {
		const ad = this.app.vault.adapter;
		if (!(await ad.exists(INBOX))) return [];
		return (await ad.list(INBOX)).files.filter((p) => p.toLowerCase().endsWith("." + PACKAGE_EXT)).sort();
	}

	/** убрать файл пакета (принятый из «Входящих» или недособранный в «Исходящих») */
	async removeFile(path: string) {
		const ad = this.app.vault.adapter;
		if (await ad.exists(path)) await ad.remove(path);
	}

	/** новый пакет в «Исходящих»: прежние убираются — новый везёт всё, что везли они */
	async outbox(name: string): Promise<OutboxSink> {
		const ad = this.app.vault.adapter;
		for (const dir of ["Ars Sync", OUTBOX, INBOX]) {
			if (!(await ad.exists(dir))) {
				try {
					await this.app.vault.createFolder(dir);
				} catch {
					await ad.mkdir(dir);
				}
			}
		}
		for (const p of (await ad.list(OUTBOX)).files) if (p.toLowerCase().endsWith("." + PACKAGE_EXT)) await ad.remove(p);
		return new OutboxSink(ad, `${OUTBOX}/${name}`);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class ArsSyncSettings extends PluginSettingTab {
	private forgetArmed = false;
	constructor(
		app: App,
		private plugin: ArsSyncPlugin,
	) {
		super(app, plugin);
	}

	display() {
		const c = this.containerEl;
		c.empty();
		const e = this.plugin.engine;
		new Setting(c)
			.setName("Имя этого устройства")
			.setDesc("Видно на другом устройстве: «Приехало с iPhone».")
			.addText((t) =>
				t.setValue(e.name || thisDevice()).onChange(async (v) => {
					await this.plugin.load_();
					await e.setName(v || thisDevice());
				}),
			);
		new Setting(c)
			.setName("Настройки Obsidian")
			.setDesc("Ездят ли настройки, темы, сниппеты и плагины (папка .obsidian). Расположение вкладок и данные Ars Sync не ездят никогда. Включи на обоих устройствах.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.syncConfig).onChange(async (v) => {
					this.plugin.settings.syncConfig = v;
					await this.plugin.saveSettings();
				}),
			);
		const pair = e.st.pair;
		new Setting(c)
			.setName("Пара")
			.setDesc(
				pair
					? `С ${e.st.peer?.name ?? "вторым устройством (ещё не ответило)"}. Создана ${new Date(pair.created).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })}.`
					: "Это устройство не в паре. Ars Sync → «Создать пару» или «Присоединиться к паре».",
			)
			.addButton((b) => b.setButtonText("Открыть Ars Sync").onClick(() => void this.plugin.openModal()));
		if (pair)
			new Setting(c)
				.setName("Забыть пару")
				.setDesc("Ключ и опись на этом устройстве стираются, файлы хранилища — нет. Потом — «Присоединиться к паре» или новая пара с первой сверкой.")
				.addButton((b) => {
					b.setButtonText(this.forgetArmed ? "Точно забыть? Нажми ещё раз" : "Забыть пару").setWarning();
					b.onClick(async () => {
						if (!this.forgetArmed) {
							this.forgetArmed = true;
							this.display();
							return;
						}
						this.forgetArmed = false;
						await e.forget();
						new Notice("Ars Sync: пара забыта.");
						this.display();
					});
				});
	}
}
