// Стенд: настоящий плагин Ars Sync на Obsidian из test/e2e/obsidian.ts. Одна страница — одно устройство.
import { App, Platform } from "obsidian";
import ArsSyncPlugin from "../../src/main";

const q = new URLSearchParams(location.search);
const device = q.get("device") === "iphone" ? "iphone" : "ipad";
Platform.isPhone = device === "iphone";
Platform.isTablet = device === "ipad";
document.body.classList.add("is-mobile", device === "iphone" ? "is-phone" : "is-tablet", q.get("theme") === "dark" ? "theme-dark" : "theme-light");

const app = new App("ArsMemoria");
const plugin = new ArsSyncPlugin(app as never, { id: "ars-sync", name: "Ars Sync", version: "0.1.0", dir: ".obsidian/plugins/ars-sync" } as never);
const P = plugin as unknown as { commands: Map<string, () => void>; settingTab: { containerEl: HTMLElement; display(): void } };

function b64(u: Uint8Array) {
	let s = "";
	for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
	return btoa(s);
}

(window as unknown as Record<string, unknown>).h = {
	app,
	plugin,
	async start() {
		await plugin.onload();
		await plugin.load_();
	},
	seed: (p: string, t: string) => app.vault.seed(p, t),
	seedBytes: (p: string, b: number[]) => app.vault.seed(p, new Uint8Array(b)),
	text: (p: string) => app.vault.text(p),
	files: () => [...app.vault.disk.files.keys()].sort(),
	/** хранилище без служебного и «До сверки» */
	vault: () => {
		const out: Record<string, string> = {};
		for (const p of [...app.vault.disk.files.keys()].sort()) {
			if (p.startsWith(".obsidian/") || p.startsWith("Ars Sync/До сверки/") || p.startsWith("Ars Sync/Исходящие/") || p.startsWith(".trash/")) continue;
			out[p] = b64(app.vault.disk.files.get(p)!.data);
		}
		return out;
	},
	command: (id: string) => P.commands.get(id)!(),
	async shared() {
		const f = window.shared;
		return f ? { name: f.name, b64: b64(new Uint8Array(await f.arrayBuffer())) } : null;
	},
	outbox: () => [...app.vault.disk.files.keys()].filter((p) => p.startsWith("Ars Sync/Исходящие/")),
	settings() {
		document.body.appendChild(P.settingTab.containerEl);
		P.settingTab.display();
		return P.settingTab.containerEl.innerText;
	},
	opened: () => (app.workspace as unknown as { opened: string[] }).opened,
	trashed: () => (app.fileManager as unknown as { trashed: string[] }).trashed,
	setLiveSync: (on: boolean) => (on ? app.plugins.enabledPlugins.add("obsidian-livesync") : app.plugins.enabledPlugins.delete("obsidian-livesync")),
};
