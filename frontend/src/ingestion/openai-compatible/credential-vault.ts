import { passkeyKey } from "./passkey";
interface VaultCredential { baseUrl: string; model?: string; apiKey: string }

export const LLM_CREDENTIAL_ID = "openai-compatible:default";
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_VAULT_PASSPHRASE_LENGTH = 12;
const MIN_PBKDF2_ITERATIONS = 100_000;
const DB_NAME = "speedreader-credentials";
const DB_VERSION = 1;
const STORE_CREDENTIALS = "encryptedCredentials";

export interface EncryptedCredentialRecord {
  id: string;
  schemaVersion: 1 | 2;
  credentialId?: string;
  baseUrl: string;
  model?: string;
  salt: string;
  iv: string;
  ciphertext: string;
  kdf?: { name: "PBKDF2"; hash: "SHA-256"; iterations: number };
  cipher: { name: "AES-GCM"; length: 256 };
  createdAt: number;
  updatedAt: number;
}

export interface CredentialMetadata {
  legacy: boolean;
  id: string;
  baseUrl: string;
  model?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CredentialRecordStore {
  get(id: string): Promise<EncryptedCredentialRecord | null>;
  put(record: EncryptedCredentialRecord, expected: string | null): Promise<void>;
  delete(id: string): Promise<void>;
}

interface CredentialSession {
  requestKey(destination: string): Promise<string>;
  close(): void;
}

export interface CredentialVault {
  openSession(id: string, destination: string, options?: { token?: string; passphrase?: string }): Promise<CredentialSession>;
  metadata(id: string): Promise<CredentialMetadata | null>;
  save(id: string, connection: VaultCredential): Promise<void>;
  unlock(id: string, passphrase?: string): Promise<VaultCredential>;
  delete(id: string): Promise<void>;
}

function bytesToBase64(bytes: Uint8Array<ArrayBufferLike>): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string, maxBytes: number): Uint8Array<ArrayBuffer> {
  if (value.length > Math.ceil(maxBytes / 3) * 4 + 4) throw new Error("Encrypted credential record is too large.");
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error("Encrypted credential record is malformed.");
  }
  if (binary.length > maxBytes) throw new Error("Encrypted credential record is too large.");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function ownedBytes(bytes: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBuffer> {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  return owned;
}

function additionalData(record: Pick<EncryptedCredentialRecord, "id" | "schemaVersion" | "baseUrl" | "model">): Uint8Array<ArrayBuffer> {
  return ownedBytes(new TextEncoder().encode(JSON.stringify({
    id: record.id,
    schemaVersion: record.schemaVersion,
    baseUrl: record.baseUrl,
    model: record.model ?? "",
  })));
}

async function deriveKey(
  subtle: SubtleCrypto,
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const material = await subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function validateRecord(record: EncryptedCredentialRecord): void {
  const kdf = record.kdf;
  const legacy = record.schemaVersion === 1 && kdf?.name === "PBKDF2" && kdf.hash === "SHA-256"
    && Number.isInteger(kdf.iterations) && kdf.iterations >= MIN_PBKDF2_ITERATIONS && kdf.iterations <= 2_000_000;
  const passkey = record.schemaVersion === 2 && typeof record.credentialId === "string"
    && /^[A-Za-z0-9_-]{1,2048}$/.test(record.credentialId);
  if (
    (!legacy && !passkey) ||
    record.cipher?.name !== "AES-GCM" ||
    record.cipher.length !== 256 ||
    typeof record.baseUrl !== "string" ||
    record.baseUrl.length > 2048 ||
    (record.model !== undefined && (typeof record.model !== "string" || record.model.length > 512))
  ) {
    throw new Error("Encrypted credential record is unsupported or malformed.");
  }
}

async function decryptApiKey(subtle: SubtleCrypto, record: EncryptedCredentialRecord, key: CryptoKey): Promise<string> {
  const iv = base64ToBytes(record.iv, 12);
  const ciphertext = base64ToBytes(record.ciphertext, 20_000);
  const plaintext = await subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(record), tagLength: 128 },
    key,
    ciphertext,
  );
  let decoded: { apiKey?: unknown };
  try { decoded = JSON.parse(new TextDecoder().decode(plaintext)); }
  finally { new Uint8Array(plaintext).fill(0); }
  if (typeof decoded.apiKey !== "string" || !decoded.apiKey || decoded.apiKey.length > 16_384) {
    throw new Error("Invalid decrypted API key.");
  }
  return decoded.apiKey;
}

export class IndexedDbCredentialRecordStore implements CredentialRecordStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_CREDENTIALS)) {
          request.result.createObjectStore(STORE_CREDENTIALS, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Unable to open the credential vault."));
      request.onblocked = () => reject(new Error("Credential vault upgrade is blocked by another app window."));
    });
    return this.dbPromise;
  }

  async get(id: string): Promise<EncryptedCredentialRecord | null> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE_CREDENTIALS, "readonly").objectStore(STORE_CREDENTIALS).get(id);
      request.onsuccess = () => resolve((request.result as EncryptedCredentialRecord | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error("Unable to read the encrypted credential."));
    });
  }

  async put(record: EncryptedCredentialRecord, expected: string | null): Promise<void> {
    const db = await this.db();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_CREDENTIALS, "readwrite");
      const store = transaction.objectStore(STORE_CREDENTIALS);
      const read = store.get(record.id);
      read.onsuccess = () => {
        if ((read.result?.ciphertext ?? null) !== expected) {
          reject(new Error("The credential changed in another window. Reopen the dialog and try again."));
          transaction.abort();
        } else store.put(record);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Unable to save the encrypted credential."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Saving the encrypted credential was aborted."));
    });
  }

  async delete(id: string): Promise<void> {
    const db = await this.db();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_CREDENTIALS, "readwrite");
      transaction.objectStore(STORE_CREDENTIALS).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Unable to forget the encrypted credential."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Forgetting the encrypted credential was aborted."));
    });
  }
}

export class EncryptedCredentialVault implements CredentialVault {
  constructor(
    private readonly store: CredentialRecordStore = new IndexedDbCredentialRecordStore(),
    private readonly cryptoImpl: Crypto = globalThis.crypto,
    private readonly obtainKey = passkeyKey,
  ) {}

  async metadata(id: string): Promise<CredentialMetadata | null> {
    const record = await this.store.get(id);
    if (!record) return null;
    validateRecord(record);
    return {
      legacy: record.schemaVersion === 1,
      id: record.id,
      baseUrl: record.baseUrl,
      model: record.model,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async save(id: string, connection: VaultCredential): Promise<void> {
    await this.write(id, connection, await this.store.get(id));
  }

  private async write(id: string, connection: VaultCredential, existing: EncryptedCredentialRecord | null) {
    if (id.length === 0 || id.length > 256) throw new Error("The credential identifier is invalid.");
    if (!connection.apiKey?.trim()) throw new Error("An API key is required.");
    if (connection.apiKey.length > 16_384) throw new Error("The API key is too large.");
    if (connection.baseUrl.length === 0 || connection.baseUrl.length > 2048) throw new Error("The endpoint is invalid.");
    if (connection.model && connection.model.length > 512) throw new Error("The model identifier is too large.");
    if (existing) validateRecord(existing);
    const salt = ownedBytes(this.cryptoImpl.getRandomValues(new Uint8Array(16)));
    const iv = ownedBytes(this.cryptoImpl.getRandomValues(new Uint8Array(12)));
    const timestamp = Date.now();
    const recordBase = {
      id,
      schemaVersion: 2 as const,
      baseUrl: connection.baseUrl,
      model: connection.model,
    };
    const { key, credentialId } = await this.obtainKey(id, salt, existing?.credentialId);
    const plaintext = new TextEncoder().encode(JSON.stringify({ apiKey: connection.apiKey }));
    const ciphertext = await this.cryptoImpl.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(recordBase), tagLength: 128 },
      key,
      plaintext,
    ).finally(() => plaintext.fill(0));
    const record: EncryptedCredentialRecord = {
      ...recordBase,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
      credentialId,
      cipher: { name: "AES-GCM", length: 256 },
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    await this.store.put(record, existing?.ciphertext ?? null);
    return { record, key };
  }

  async openSession(id: string, destination: string, options: { token?: string; passphrase?: string } = {}) {
    const record = await this.store.get(id);
    if (options.token) {
      const saved = await this.write(id, { baseUrl: destination, apiKey: options.token }, record);
      return this.session(saved.record, saved.key);
    }
    if (!record || record.id !== id || record.baseUrl !== destination) {
      throw new Error("Connect a passkey-protected API key for this endpoint.");
    }
    validateRecord(record);
    if (record.schemaVersion === 1) {
      const connection = await this.decryptRecord(record, options.passphrase);
      const saved = await this.write(id, connection, record);
      return this.session(saved.record, saved.key);
    }
    const { key } = await this.obtainKey(id, base64ToBytes(record.salt, 16), record.credentialId);
    return this.session(record, key);
  }

  private session(record: EncryptedCredentialRecord, key: CryptoKey | undefined): CredentialSession {
    return {
      requestKey: async url => {
        if (!key || url !== record.baseUrl) throw new Error("Reconnect to use this credential.");
        const token = await decryptApiKey(this.cryptoImpl.subtle, record, key);
        if (!key) throw new Error("Session closed.");
        return token;
      },
      close: () => { key = undefined; },
    };
  }

  async unlock(id: string, passphrase?: string): Promise<VaultCredential> {
    const record = await this.store.get(id);
    if (!record) throw new Error("No encrypted API key is saved on this device.");
    validateRecord(record);
    if (record.id !== id) throw new Error("Unexpected credential record.");
    const connection = await this.decryptRecord(record, passphrase);
    if (record.schemaVersion === 1) await this.write(id, connection, record);
    return connection;
  }

  private async decryptRecord(record: EncryptedCredentialRecord, passphrase?: string) {
    if ((passphrase?.length ?? 0) > 1024) throw new Error("Unable to unlock the saved API key. Check the vault passphrase.");
    if (record.schemaVersion === 1 && !passphrase) throw new Error("Unlock the legacy credential before use.");
    const passkey = record.schemaVersion === 2 ? await this.obtainKey(record.id, base64ToBytes(record.salt, 16), record.credentialId) : undefined;
    let connection: VaultCredential;
    try {
      const salt = base64ToBytes(record.salt, 16);
      const iv = base64ToBytes(record.iv, 12);
      if (salt.length !== 16 || iv.length !== 12) throw new Error("Invalid cryptographic parameters.");
      const key = passkey?.key ?? await deriveKey(this.cryptoImpl.subtle, passphrase ?? "", salt, record.kdf!.iterations);
      connection = { baseUrl: record.baseUrl, model: record.model, apiKey: await decryptApiKey(this.cryptoImpl.subtle, record, key) };
    } catch {
      throw new Error("Unable to unlock the saved API key. Check your passkey or legacy passphrase.");
    }
    return connection;
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
  }
}

/** Keep only ciphertext for connections that expire when the reader closes. */
export function sessionVault(): CredentialVault {
  const records = new Map<string, EncryptedCredentialRecord>();
  return new EncryptedCredentialVault({
    async get(id) { return records.get(id) ?? null; },
    async put(record, expected) {
      if ((records.get(record.id)?.ciphertext ?? null) !== expected) throw new Error("Credential changed.");
      records.set(record.id, record);
    },
    async delete(id) { records.delete(id); },
  });
}
