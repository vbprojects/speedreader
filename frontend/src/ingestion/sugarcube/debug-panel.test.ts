import { deepEqual, equal, match } from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createDebugPanel, inspectVariable } from "./debug-panel";
import type { PassageSnapshot } from "./story-actions";

test("debugger searches values and passage source and dispatches the selected live outcome", () => {
  const { window } = new JSDOM("<body></body>");
  const doc = window.document;
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  let page: PassageSnapshot = { turn: 1, revision: 1, text: "Hello", controls: [] };
  const state = { passage: "Home", variables: { hero: { name: "Ada" } }, temporary: { score: 12 } };
  const events: string[] = [];
  const panel = createDebugPanel(doc, {
    State: state,
    Story: { lookupWith: () => [{ title: "Home", text: "Hello" }, { title: "Fork", text: "The road splits." }] },
    Engine: { play(title) {
      state.passage = title;
      page = { ...page, turn: 2, revision: 2, controls: [{ id: "c1", label: "Left" }, { id: "c2", label: "Right" }] };
    } },
  }, () => page, (revision, id) => { events.push(revision + "/" + id); return true; },
  (kind, _label, fn) => { fn(); events.push(kind); }, () => {});
  const q = <T extends HTMLElement>(selector: string) => panel.host.shadowRoot!.querySelector<T>(selector)!;
  function search(id: string, value: string) {
    const input = q<HTMLInputElement>(id); input.value = value;
    input.dispatchEvent(new window.Event("input"));
  }
  try {
    panel.open();
    search("#query", "ada"); equal(q<HTMLSelectElement>("#variables").value, "$hero");
    search("#query", "12"); equal(q<HTMLSelectElement>("#variables").value, "_score");
    q<HTMLTextAreaElement>("#value").value = "invalid"; q("#apply").click();
    equal(state.temporary.score, 12);
    q<HTMLTextAreaElement>("#value").value = "24"; q("#apply").click();
    equal(state.temporary.score, 24);
    search("#query", "score");
    state.temporary.score = 36; q("#apply").click();
    equal(state.temporary.score, 36); match(q("output").textContent!, /story changed/i);
    search("#search", "ROAD"); equal(q<HTMLSelectElement>("#passages").value, "Fork");
    q("#enter").click(); equal(state.passage, "Fork");
    q("#outcomes button:nth-child(2)").click();
    deepEqual(events, ["debug-variable", "debug-passage", "2/c2", "debug-outcome"]);
  } finally { window.close(); }
});

test("special and cyclic game values cannot be silently converted into JSON", () => {
  const cycle: unknown[] = []; cycle.push(cycle);
  for (const value of [cycle, new Date(), new Map(), { value: Infinity }, { missing: undefined }]) {
    equal(inspectVariable(value).editable, false);
  }
  deepEqual(inspectVariable({ stats: [2, true, null] }), { editable: true, text: '{"stats":[2,true,null]}' });
});
