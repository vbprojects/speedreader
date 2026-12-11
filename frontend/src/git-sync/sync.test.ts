import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { IndexedDb } from "../db/indexeddb";
import type { Book } from "../db/types";
import { makeSlot, nextAuto, parseSlot } from "../db/story-slots";
import { IngestionEngine } from "../ingestion";
import type { Snapshot } from "../ingestion/sugarcube/storage-protocol";
import { LibraryStore } from "../library/store";
import { openVault } from "./crypto";
import { encode, SaveRepository } from "./repository";
import { syncBook } from "./sync";

const lockTails = new Map<string, Promise<void>>();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  locks: { request: async (name: string, run: () => Promise<unknown>) => {
    const previous = lockTails.get(name) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => done);
    lockTails.set(name, tail);
    await previous;
    try { return await run(); }
    finally { release(); if (lockTails.get(name) === tail) lockTails.delete(name); }
  } },
} });

const book: Book = { id: "shared-text", title: "Shared text", author: "", format: "txt",
  addedAt: 1, wordCount: 100, chapterCount: 1, parserVersion: 1 };

class MemoryRepository extends SaveRepository {
  private files = new Map<string, { sha: string; bytes: Uint8Array<ArrayBuffer> }>();
  private history = new Map<string, Uint8Array<ArrayBuffer>[]>();
  readDelayMs = 0;
  constructor() { super("https://github.com/person/saves", async () => "test-token"); }
  override async verify() {}
  override async read(path: string) {
    if (this.readDelayMs) await new Promise(resolve => setTimeout(resolve, this.readDelayMs));
    const file = this.files.get(path);
    return file ? { sha: file.sha, bytes: file.bytes.slice() } : null;
  }
  override async write(path: string, bytes: Uint8Array<ArrayBuffer>, sha?: string) {
    const current = this.files.get(path);
    if (current?.sha !== sha) throw new Error("Concurrent repository change");
    const next = crypto.randomUUID();
    this.files.set(path, { sha: next, bytes: bytes.slice() });
    const versions = this.history.get(path) ?? [];
    versions.push(bytes.slice()); this.history.set(path, versions);
    return next;
  }
  replay(path: string, index: number) {
    const bytes = this.history.get(path)?.[index];
    assert.ok(bytes);
    this.files.set(path, { sha: crypto.randomUUID(), bytes: bytes.slice() });
  }
  versions(path: string) { return this.history.get(path)?.length ?? 0; }
}

function baselines(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

async function device(factory: IDBFactory) {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: IDBKeyRange });
  const db = new IndexedDb();
  await db.addBook(book);
  return { db, library: new LibraryStore(db, new IngestionEngine([])), baseline: baselines() };
}

test("simultaneous tabs serialize a book sync before reading its revision", async () => {
  const repo = new MemoryRepository();
  const a = await device(new IDBFactory());
  const vault = await openVault(repo, "a long test passphrase");
  const path = await vault.path(book.id);
  await a.db.saveReaderState({ bookId: book.id, position: 10, lastOpenedAt: 1, settings: {} });
  repo.readDelayMs = 10;
  const results = await Promise.all([
    syncBook(repo, vault, a.library, book, a.baseline),
    syncBook(repo, vault, a.library, book, a.baseline),
  ]);
  assert.deepEqual(results.sort(), ["Up to date", "Uploaded"]);
  assert.equal(repo.versions(path), 1);
});

test("two devices accept newer saves but reject replayed encrypted history", async () => {
  const repo = new MemoryRepository();
  const a = await device(new IDBFactory());
  const b = await device(new IDBFactory());
  const vault = await openVault(repo, "a long test passphrase");
  const path = await vault.path(book.id);
  await a.db.saveReaderState({ bookId: book.id, position: 10, lastOpenedAt: 1, settings: {} });
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Uploaded");
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline), "Downloaded");
  assert.equal((await b.db.getReaderState(book.id))?.position, 10);

  await a.db.patchReaderState(book.id, { position: 20 });
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Uploaded");
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline), "Downloaded");
  assert.equal((await b.db.getReaderState(book.id))?.position, 20);

  await b.db.patchReaderState(book.id, { position: 30 });
  await a.db.patchReaderState(book.id, { position: 40 });
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Uploaded");
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline), "Conflict — kept both versions");
  assert.equal((await b.db.getReaderState(book.id))?.position, 30);
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline, () => "local"), "Uploaded");
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Downloaded");
  assert.equal((await a.db.getReaderState(book.id))?.position, 30);

  await a.db.patchReaderState(book.id, { position: 55 });
  await b.db.patchReaderState(book.id, { position: 60 });
  await syncBook(repo, vault, b.library, book, b.baseline);
  const versions = repo.versions(path);
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline, async () => "cloud" as const), "Downloaded");
  assert.equal((await a.db.getReaderState(book.id))?.position, 60);
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Up to date");
  assert.equal(repo.versions(path), versions);

  repo.replay(path, 0);
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline), "Rollback blocked");
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline, () => "cloud"), "Rollback blocked");
  assert.equal((await b.db.getReaderState(book.id))?.position, 60);
  assert.equal(await syncBook(repo, vault, b.library, book, b.baseline, reason => {
    assert.equal(reason, "rollback");
    return "local";
  }), "Uploaded");
  assert.equal(JSON.parse(await vault.open(path, (await repo.read(path))!.bytes)).value, "60");
});

test("legacy encrypted saves migrate, then a replay of the legacy blob is rejected", async () => {
  const repo = new MemoryRepository();
  const a = await device(new IDBFactory());
  const vault = await openVault(repo, "a long test passphrase");
  const path = await vault.path(book.id);
  await repo.write(path, await vault.seal(path, "12"));
  await a.db.saveReaderState({ bookId: book.id, position: 12, lastOpenedAt: 1, settings: {} });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("12"));
  a.baseline.setItem("speedreader.git-sync." + path, encode(new Uint8Array(hash)));
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Uploaded");
  assert.equal((await a.db.getReaderState(book.id))?.position, 12);
  assert.match(await vault.open(path, (await repo.read(path))!.bytes), /"sequence":1/);
  repo.replay(path, 0);
  assert.equal(await syncBook(repo, vault, a.library, book, a.baseline), "Rollback blocked");
  assert.equal((await a.db.getReaderState(book.id))?.position, 12);
});

test("slots rotate, reject stale writes and disappear with the story", async () => {
  const deviceOne = await device(new IDBFactory());
  const checkpoint = { passage: "Garden", snapshot: { local: [], session: [] } };
  for (let turn = 0; turn < 6; turn++) {
    const slots = await deviceOne.library.storySlots(book.id);
    const id = nextAuto(slots);
    const slot = makeSlot(book.id, checkpoint, "Autosave", "", id);
    slot.savedAt = turn + 1;
    await deviceOne.library.writeSlot(slot, slots.find(entry => entry.id === id)?.revision ?? null);
    await assert.rejects(deviceOne.library.writeSlot(slot, null), /changed/);
    assert.throws(() => parseSlot(slot, "another"), /different story/);
  }
  const saved = await deviceOne.library.storySlots(book.id);
  assert.equal(saved.length, 5);
  assert.equal(Math.min(...saved.map(slot => slot.savedAt)), 2);
  await deviceOne.db.deleteBookCascade(book.id);
  assert.deepEqual(await deviceOne.library.storySlots(book.id), []);
});

test("two devices merge independent slots, keep both branches and sync deletion", async () => {
  const story: Book = { ...book, id: "slot-story", format: "sugarcube-2-runtime" };
  const repo = new MemoryRepository();
  const first = await device(new IDBFactory());
  const second = await device(new IDBFactory());
  for (const client of [first, second]) await client.db.addBook(story);
  const vault = await openVault(repo, "a long test passphrase");
  const checkpoint = { passage: "Garden", runtime: "state", snapshot: { local: [], session: [] } };
  const original = makeSlot(story.id, checkpoint, "Branch");
  await first.library.writeSlot(original, null);
  await second.library.writeSlot(makeSlot(story.id, checkpoint, "Independent"), null);
  const sync = (client: typeof first) => syncBook(repo, vault, client.library, story, client.baseline);
  await sync(first);
  await sync(second);
  await sync(first);
  assert.equal((await first.library.storySlots(story.id)).length, 2);
  for (const [client, name] of [[first, "Cloud"], [second, "Local"]] as const) {
    await client.library.writeSlot(makeSlot(story.id, checkpoint, name, "", original.id), original.revision);
  }
  await sync(first);
  await syncBook(repo, vault, second.library, story, second.baseline, (reason, slot) => {
    assert.equal(reason, "conflict");
    assert.equal(slot, "Local");
    return "both";
  });
  await sync(first);
  const merged = await first.library.storySlots(story.id);
  assert.deepEqual(merged.map(slot => slot.name).sort(), ["Cloud", "Independent", "Local (local)"]);
  const removed = merged[0];
  await first.library.writeSlot({ ...removed, deleted: true, revision: crypto.randomUUID() }, removed.revision);
  await sync(first);
  await sync(second);
  assert.equal((await second.library.storySlots(story.id)).filter(slot => !slot.deleted).length, 2);
});

test("published story storage rejects replay without replacing the newer snapshot", async () => {
  const story: Book = { ...book, id: "shared-story", format: "sugarcube-2-runtime" };
  const repo = new MemoryRepository();
  const a = await device(new IDBFactory());
  const b = await device(new IDBFactory());
  for (const db of [a.db, b.db]) {
    await db.addBook(story);
    await db.saveInteractiveSource({ bookId: story.id, sourceHash: story.id, schemaVersion: 1,
      format: "sugarcube-2-runtime", mimeType: "text/html", html: "<html></html>",
      story: { title: story.title, ifid: "test", startNode: "1" } });
  }
  const vault = await openVault(repo, "a long test passphrase");
  const path = await vault.path(story.id);
  const snapshot = (value: string): Snapshot => ({ local: [["save", value]], session: [] });
  await a.db.saveReaderState({ bookId: story.id, position: 0, lastOpenedAt: 1, settings: {} });
  await a.db.replacePublishedStorage(story.id, { sourceHash: story.id, expected: null,
    revision: "first", snapshot: snapshot("first") });
  assert.equal(await syncBook(repo, vault, a.library, story, a.baseline), "Uploaded");
  assert.equal(await syncBook(repo, vault, b.library, story, b.baseline), "Downloaded");
  assert.deepEqual((await b.db.loadPublishedStorage(story.id, story.id)).snapshot, snapshot("first"));

  await a.db.replacePublishedStorage(story.id, { sourceHash: story.id, expected: "first",
    revision: "second", snapshot: snapshot("second") });
  assert.equal(await syncBook(repo, vault, a.library, story, a.baseline), "Uploaded");
  const current = await b.db.loadPublishedStorage(story.id, story.id);
  await b.db.replacePublishedStorage(story.id, { sourceHash: story.id, expected: current.revision,
    revision: "local", snapshot: snapshot("local") });
  assert.equal(await syncBook(repo, vault, b.library, story, b.baseline), "Conflict — kept both versions");
  assert.equal(await syncBook(repo, vault, b.library, story, b.baseline, () => "cloud"), "Downloaded");
  repo.replay(path, 0);
  assert.equal(await syncBook(repo, vault, b.library, story, b.baseline), "Rollback blocked");
  assert.deepEqual((await b.db.loadPublishedStorage(story.id, story.id)).snapshot, snapshot("second"));
});
