// Шифрование: ключ пары из фразы (Argon2id), ключ пакета (HKDF), кадры AES-256-GCM, отпечатки SHA-256.
// Argon2id, HKDF и SHA-256 — @noble/hashes (чистый JS, без wasm), AES-GCM — WebCrypto (встроен в iOS).

import { argon2id } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex, u32, utf8 } from "./bytes";

/** Argon2id: 32 МБ памяти, 3 прохода — на iPhone около секунды */
export const KDF = { t: 3, m: 32768, p: 1 } as const;

/** фраза к одному виду: регистр, «ё», лишние пробелы не важны (iOS сам ставит заглавную в начале) */
export function normalizePhrase(phrase: string): string {
	return phrase.normalize("NFKC").toLowerCase().replace(/ё/g, "е").trim().replace(/\s+/g, " ");
}

/** ключ пары из фразы и соли пары */
export function deriveMaster(phrase: string, salt: Uint8Array): Uint8Array {
	return argon2id(utf8(normalizePhrase(phrase)), salt, { ...KDF, dkLen: 32 });
}

/** у каждого пакета свой ключ */
export function packageKey(master: Uint8Array, nonce: Uint8Array): Uint8Array {
	return hkdf(sha256, master, nonce, utf8("ars-sync package v1"), 32);
}

const buf = (b: Uint8Array) => b as unknown as BufferSource;

export async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
	return globalThis.crypto.subtle.importKey("raw", buf(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** номер кадра — в нонсе: ключ у пакета свой, поэтому нонс не повторяется */
function iv(index: number): Uint8Array {
	const b = new Uint8Array(12);
	b.set(u32(index), 8);
	return b;
}

export async function seal(key: CryptoKey, index: number, aad: Uint8Array, plain: Uint8Array): Promise<Uint8Array> {
	const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv(index)), additionalData: buf(aad), tagLength: 128 }, key, buf(plain));
	return new Uint8Array(ct);
}

/** null — кадр не тот (чужой ключ, подмена, порча) */
export async function unseal(key: CryptoKey, index: number, aad: Uint8Array, ct: Uint8Array): Promise<Uint8Array | null> {
	try {
		const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv(index)), additionalData: buf(aad), tagLength: 128 }, key, buf(ct));
		return new Uint8Array(pt);
	} catch {
		return null;
	}
}

/** отпечаток по кускам */
export function hasher() {
	const h = sha256.create();
	return {
		update(b: Uint8Array) {
			h.update(b);
		},
		hex: () => hex(h.digest()),
	};
}

export const sha256hex = (b: Uint8Array): string => hex(sha256(b));
