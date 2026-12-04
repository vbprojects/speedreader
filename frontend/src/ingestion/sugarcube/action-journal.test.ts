import assert from "node:assert/strict";
import { test } from "node:test";
import { appendAction, nativeCheckpoint, PREFIX, readJournal } from "./action-journal";
import { createStorageBridge } from "./storage-frame";
import * as protocol from "./storage-protocol";

test("merging runs across reopen retains ordered choices and values", () => {
  const entries = new Map<string, string>();
  const store = {
    get: (key: string) => entries.get(PREFIX + key),
    commit(remove: string[], put: [string, string][]) {
      for (const key of remove) entries.delete(PREFIX + key);
      for (const [key, value] of put) entries.set(PREFIX + key, value);
    },
  };
  for (let i = 1; i <= 337; i++) {
    appendAction(store, { source: "reader", kind: "text-input", label: "Name", value: String(i),
      before: "Intro", after: "Next", time: i }, "checkpoint-" + i);
    const { actions, checkpoint } = readJournal([...entries]);
    assert.deepEqual(actions.map(action => action.value), Array.from({ length: i }, (_, n) => String(n + 1)));
    assert.equal(checkpoint, "checkpoint-" + i);
  }
  assert.ok(entries.size < 8);
  appendAction(store, { source: "twine", kind: "click", label: "Continue", before: "A", after: "B", time: 338 });
  assert.equal(readJournal([...entries]).checkpoint, undefined);
});

test("failed merges preserve the previous checkpoint; story scripts cannot clear private runs", () => {
  const bridge = createStorageBridge(protocol, { postMessage() {}, close() {} } as unknown as MessagePort,
    protocol.empty(), "journal-test-epoch-12345", { now: () => 0, setTimeout: () => 1, clearTimeout() {} }, PREFIX);
  bridge.journal.commit([], [["run-0", "old"], ["native", "save"]]);
  bridge.local.setItem("slot", "user-save");
  assert.equal(bridge.local.length, 1);
  assert.equal(bridge.local.key(0), "slot");
  bridge.local.clear();
  assert.equal(bridge.local.getItem(PREFIX + "native"), null);
  assert.throws(() => bridge.journal.commit(["run-0"], [["run-1", "new"], ["native", "x".repeat(protocol.LIMIT.area)]]));
  assert.equal(bridge.journal.get("run-0"), "old");
  assert.equal(bridge.journal.get("run-1"), undefined);
  assert.equal(bridge.journal.get("native"), "save");
});

test("uses the bundled engine's current or legacy serializer", () => {
  assert.equal(nativeCheckpoint({ Save: { base64: { save: () => "modern" }, serialize: () => "legacy" } }), "modern");
  assert.equal(nativeCheckpoint({ Save: { serialize: () => "legacy" } }), "legacy");
});
