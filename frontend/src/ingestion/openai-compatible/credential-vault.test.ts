import { equal, rejects } from "node:assert/strict";
import { test } from "node:test";
import {
  EncryptedCredentialVault,
  type CredentialRecordStore,
  type EncryptedCredentialRecord,
  LLM_CREDENTIAL_ID,
} from "./credential-vault";

class MemoryStore implements CredentialRecordStore {
  record: EncryptedCredentialRecord | null = null;
  async get(id: string) { return this.record?.id === id ? structuredClone(this.record) : null; }
  async put(record: EncryptedCredentialRecord) { this.record = structuredClone(record); }
  async delete(id: string) { if (this.record?.id === id) this.record = null; }
}

async function authenticator() {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return async () => ({ credentialId: "test-id", key });
}

test("passkey vault encrypts, unlocks, and forgets an API key", async () => {
  const store = new MemoryStore();
  const vault = new EncryptedCredentialVault(store, crypto, await authenticator());
  await vault.save(LLM_CREDENTIAL_ID, { baseUrl: "https://provider.example/v1", apiKey: "provider-secret" });
  equal(JSON.stringify(store.record).includes("provider-secret"), false);
  equal(store.record?.schemaVersion, 2);
  equal((await vault.unlock(LLM_CREDENTIAL_ID)).apiKey, "provider-secret");
  const other = new EncryptedCredentialVault(store, crypto, await authenticator());
  await rejects(other.unlock(LLM_CREDENTIAL_ID), /Unable to unlock/);
  store.record!.baseUrl = "https://different.example";
  await rejects(vault.unlock(LLM_CREDENTIAL_ID), /Unable to unlock/);
  await vault.delete(LLM_CREDENTIAL_ID);
  equal(await vault.metadata(LLM_CREDENTIAL_ID), null);
});

test("legacy passphrase unlock migrates only after successful passkey enrollment", async () => {
  const store = new MemoryStore();
  store.record = {
    "id": "legacy",
    "schemaVersion": 1,
    "baseUrl": "https://fixture.test",
    "salt": "vr3yfNpGGFEXZbPeTitGwg==",
    "iv": "FnKG/DVsVe9F5dXF",
    "ciphertext": "RPPkOiWlssv1ewS7j0x7k14fqnwqOtGeAj9h0XJ9jG/kOc89WRrs",
    "kdf": {
      "name": "PBKDF2",
      "hash": "SHA-256",
      "iterations": 100000
    },
    "cipher": {
      "name": "AES-GCM",
      "length": 256
    },
    "createdAt": 0,
    "updatedAt": 0
  };
  const cancelled = new EncryptedCredentialVault(store, crypto, async () => { throw new Error("Cancelled"); });
  await rejects(cancelled.unlock("legacy", "legacy test passphrase"), /Cancelled/);
  equal(store.record.schemaVersion, 1);
  const vault = new EncryptedCredentialVault(store, crypto, await authenticator());
  await rejects(vault.unlock("legacy", "wrong"), /Unable to unlock/);
  equal((await vault.unlock("legacy", "legacy test passphrase")).apiKey, "test-token");
  equal(store.record.schemaVersion, 2);
  equal((await vault.unlock("legacy")).apiKey, "test-token");
});

test("one passkey operation covers saving or reopening a token and all requests in a sync", async () => {
  let prompts = 0;
  const obtain = await authenticator();
  const vault = new EncryptedCredentialVault(new MemoryStore(), crypto, async () => { prompts++; return obtain(); });
  const endpoint = "https://github.com/person/saves";
  for (const token of ["test-token", undefined]) {
    const session = await vault.openSession("git-sync:repository", endpoint, { token });
    for (let index = 0; index < 4; index++) equal(await session.requestKey(endpoint), "test-token");
    await rejects(session.requestKey(endpoint + "-other"));
    session.close();
    await rejects(session.requestKey(endpoint));
    equal(prompts, token ? 1 : 2);
  }
});

test("chat unlock is endpoint-bound, reused within one chat and revoked on close", async () => {
  let prompts = 0;
  const obtain = await authenticator();
  const vault = new EncryptedCredentialVault(new MemoryStore(), crypto, async () => { prompts++; return obtain(); });
  const endpoint = "https://example.test";
  await vault.save("chat", { baseUrl: endpoint, apiKey: "test-token" });
  prompts = 0;
  const chat = await vault.openSession("chat", endpoint);
  equal(await chat.requestKey(endpoint), "test-token");
  equal(await chat.requestKey(endpoint), "test-token");
  await rejects(chat.requestKey("https://other.test"));
  equal(prompts, 1);
  chat.close();
  await rejects(chat.requestKey(endpoint));
  const next = await vault.openSession("chat", endpoint);
  equal(prompts, 2);
  next.close();
});
