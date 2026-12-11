// Ключ пары — в хранилище секретов Obsidian (SecretStorage, с 1.11.4), вне хранилища заметок.
// Старый Obsidian — в его памяти на этом устройстве (localStorage приложения), тоже не в файлах.

import type { App } from "obsidian";
import { b64, fromB64 } from "../core/bytes";
import type { KeyStore } from "../core/engine";

type Secrets = { getSecret(id: string): string | null; setSecret(id: string, secret: string): void };

export class ObsidianKeys implements KeyStore {
	constructor(private app: App) {}

	private get secrets(): Secrets | null {
		return ((this.app as unknown as { secretStorage?: Secrets }).secretStorage as Secrets | undefined) ?? null;
	}
	private id(pair: string) {
		return `ars-sync-${pair.toLowerCase().replace(/[^a-z0-9-]/g, "")}`;
	}

	async get(pair: string): Promise<Uint8Array | null> {
		const id = this.id(pair);
		const v = this.secrets?.getSecret(id) || (this.app.loadLocalStorage(id) as string | null);
		return v ? fromB64(v) : null;
	}

	async set(pair: string, key: Uint8Array) {
		const id = this.id(pair);
		if (this.secrets) this.secrets.setSecret(id, b64(key));
		else this.app.saveLocalStorage(id, b64(key));
	}

	async remove(pair: string) {
		const id = this.id(pair);
		this.secrets?.setSecret(id, "");
		this.app.saveLocalStorage(id, null);
	}
}

/** номер этого устройства: в памяти Obsidian на устройстве, не в файлах — копия хранилища его не унесёт */
export function deviceId(app: App): string {
	const k = "ars-sync-device";
	let id = app.loadLocalStorage(k) as string | null;
	if (!id) {
		const b = new Uint8Array(8);
		crypto.getRandomValues(b);
		id = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
		app.saveLocalStorage(k, id);
	}
	return id;
}
