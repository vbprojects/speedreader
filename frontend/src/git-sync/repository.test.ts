import test from "node:test";
import assert from "node:assert/strict";
import { repositoryUrl, SaveRepository } from "./repository";
import { openVault } from "./crypto";

test("connection addresses exclude credentials, query tokens and off-device plaintext HTTP", () => {
  for (const url of ["http://example.org/a/b", "https://secret@example.org/a/b", "https://example.org/a/b?token=secret",
    "https://example.org/a/b#secret", "http://localhost.example.org/a/b", "file:///a/b"]) assert.throws(() => repositoryUrl(url));
  assert.equal(repositoryUrl("http://127.0.0.1:3000/a/b.git/"), "http://127.0.0.1:3000/a/b");
});

test("private vault survives a new client, rejects wrong passphrases and binds ciphertext to its save path", async t => {
  const files = new Map<string, string>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith("https://api.github.com/repos/person/saves"));
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    if (!url.includes("/contents/")) return Response.json({ private: true });
    if (init.method === "PUT") {
      files.set(url, JSON.parse(String(init.body)).content);
      return Response.json({ content: { sha: "1".repeat(40) } });
    }
    const content = files.get(url);
    return content ? Response.json({ type: "file", sha: "1".repeat(40), encoding: "base64", content })
      : new Response(null, { status: 404 });
  });
  const repo = new SaveRepository("https://github.com/person/saves", async () => "disposable");
  const first = await openVault(repo, "test passphrase 1");
  const path = await first.path("book");
  const ciphertext = await first.seal(path, "book save");
  const second = await openVault(repo, "test passphrase 1");
  assert.equal(await second.path("book"), path);
  assert.equal(await second.open(path, ciphertext), "book save");
  await assert.rejects(second.open(await second.path("another"), ciphertext));
  await assert.rejects(openVault(repo, "test passphrase 2"), /unlock/);
});

test("an expired credential fails before any repo files are fetched or written", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await assert.rejects(openVault(new SaveRepository("https://github.com/person/saves", async () => "expired"), "test passphrase 1"), /401/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("each Git fetch uses a fresh credential and denial prevents a request", async t => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("Authorization")!);
    return Response.json({ private: true });
  });
  let prompts = 0;
  const repo = new SaveRepository("https://github.com/person/saves", async () => {
    if (++prompts === 3) throw new Error("Cancelled");
    return "test-" + prompts;
  });
  await repo.verify();
  await repo.verify();
  await assert.rejects(repo.verify(), /Cancelled/);
  assert.deepEqual(seen, ["Bearer test-1", "Bearer test-2"]);
});
