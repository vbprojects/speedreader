import { SaveRepository, decode, encode } from "./repository";
import { MIN_VAULT_PASSPHRASE_LENGTH, PBKDF2_ITERATIONS } from "../ingestion/openai-compatible/credential-vault";

const utf8 = new TextEncoder();
const headerPath = "speedreader/v1/vault.json";
export async function openVault(repo: SaveRepository, password: string) {
  if (password.length < MIN_VAULT_PASSPHRASE_LENGTH || password.length > 1024) throw new Error("Use a vault passphrase between 12 and 1024 characters.");
  await repo.verify();
  const header = await repo.read(headerPath);
  const stored = header && JSON.parse(new TextDecoder().decode(header.bytes));
  if (header && (stored?.version !== 1 || typeof stored.salt !== "string" || typeof stored.iv !== "string" || typeof stored.key !== "string")) throw new Error("Unsupported vault header.");
  const salt = stored ? decode(stored.salt) : crypto.getRandomValues(new Uint8Array(16));
  const iv = stored ? decode(stored.iv) : crypto.getRandomValues(new Uint8Array(12));
  if (iv.length !== 12 || salt.length !== 16) throw new Error("Invalid vault header.");
  const passwordKey = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, ["deriveKey"]);
  const wrap = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS, salt },
    passwordKey, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  let keys: Uint8Array<ArrayBuffer>;
  if (stored) {
    try { keys = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, wrap, decode(stored.key))); }
    catch { throw new Error("Unable to unlock repository. Check the vault passphrase."); }
  } else {
    keys = crypto.getRandomValues(new Uint8Array(64));
    const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrap, keys);
    await repo.write(headerPath, utf8.encode(JSON.stringify({ version: 1, salt: encode(salt), iv: encode(iv), key: encode(new Uint8Array(wrapped)) })));
  }
  if (keys.length !== 64) throw new Error("Invalid vault key.");
  const cipher = await crypto.subtle.importKey("raw", keys.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  const names = await crypto.subtle.importKey("raw", keys.slice(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return {
    async path(bookId: string) {
      const mac = await crypto.subtle.sign("HMAC", names, utf8.encode(bookId));
      return "speedreader/v1/" + Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, "0")).join("") + ".bin";
    },
    async seal(path: string, value: string) {
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: utf8.encode(path) }, cipher, utf8.encode(value));
      const bytes = new Uint8Array(12 + encrypted.byteLength);
      bytes.set(nonce); bytes.set(new Uint8Array(encrypted), 12);
      return bytes;
    },
    async open(path: string, bytes: Uint8Array<ArrayBuffer>) {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: utf8.encode(path) }, cipher, bytes.subarray(12));
      return new TextDecoder().decode(plain);
    },
  };
}
