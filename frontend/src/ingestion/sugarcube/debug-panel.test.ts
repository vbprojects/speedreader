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
  const state = { length: 1, size: 1, passage: "Home", variables: { hero: { name: "Ada" } }, temporary: { score: 12 } };
  const events: string[] = [];
  const panel = createDebugPanel(doc, {
    State: state,
    Story: { lookupWith: () => [{ title: "Home", text: "Hello" }, { title: "Fork", text: "The road splits." }] },
    Engine: { play(title) {
      state.length = state.size = 2;
      state.passage = title;
      page = { ...page, turn: 2, revision: 2, controls: [{ id: "c1", label: "Left" }, { id: "c2", label: "Right" }] };
    }, backward() {
      state.length = 1; state.passage = "Home"; state.temporary.score = 12;
      return true;
    }, forward() {
      state.length = 2; state.passage = "Fork"; state.temporary.score = 36;
      return true;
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
    equal(q<HTMLButtonElement>("#back").disabled, true);
    equal(q<HTMLButtonElement>("#forward").disabled, true);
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
    equal(q<HTMLButtonElement>("#back").disabled, false);
    q("#back").click();
    equal(q("#current").textContent, "Outcomes in Home");
    equal(q<HTMLTextAreaElement>("#value").value, "12");
    equal(q<HTMLButtonElement>("#back").disabled, true);
    equal(q<HTMLButtonElement>("#forward").disabled, false);
    q("#forward").click();
    equal(q("#current").textContent, "Outcomes in Fork");
    equal(q<HTMLTextAreaElement>("#value").value, "36");
    equal(q<HTMLButtonElement>("#forward").disabled, true);
    deepEqual(events, ["debug-variable", "debug-passage", "2/c2", "debug-outcome", "debug-history", "debug-history"]);
  } finally { window.close(); }
});

test("special and cyclic game values cannot be silently converted into JSON", () => {
  const cycle: unknown[] = []; cycle.push(cycle);
  for (const value of [cycle, new Date(), new Map(), { value: Infinity }, { missing: undefined }]) {
    equal(inspectVariable(value).editable, false);
  }
  deepEqual(inspectVariable({ stats: [2, true, null] }), { editable: true, text: '{"stats":[2,true,null]}' });
});

test("the debugger can inspect and force a hidden branch independently of rendered actions", () => {
  const { window } = new JSDOM("<body></body>");
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  const page: PassageSnapshot = { turn: 1, revision: 1, name: "Gate", text: "", controls: [{ id: "c1", label: "Wait" }] };
  const passages = [
    { name: "Gate", text: "<<if $key>>[[Unlock->Vault][$key = true]]<<else>>[[Wait]]<</if>>" },
    { name: "Vault", text: "A hidden room." }, { name: "Wait", text: "A quiet room." }, { name: "Garden", text: "" },
  ];
  const journal: string[] = [];
  const panel = createDebugPanel(window.document, undefined, () => page, () => { throw Error("Unexpected live action"); },
    (kind, name, perform) => { perform(); journal.push(kind + "/" + name); }, () => {},
    { css: "", palette: {}, passages: () => passages, liveTargets: () => ["Garden", "Wait"],
      enter: name => { page.name = name; page.turn++; } });
  const q = <T extends HTMLElement>(sel: string) => panel.host.shadowRoot!.querySelector<T>(sel)!;
  try {
    panel.open();
    const next = q<HTMLSelectElement>("#next-passages");
    deepEqual(Array.from(next.options, o => o.value), ["Vault", "Wait", "Garden"]);
    equal(q("#outcomes").textContent, "Wait");
    next.value = "Vault"; panel.refresh();
    q("#inspect-next").click();
    equal(page.name, "Gate"); equal(q("pre").textContent, "A hidden room.");
    const select = q<HTMLSelectElement>("#passages");
    select.value = "Gate"; select.dispatchEvent(new window.Event("change"));
    next.value = "Vault"; q("#force-next").click();
    equal(page.name, "Vault"); equal(q("#next-heading").textContent, "Possible next passages from Vault");
    deepEqual(journal, ["debug-force-passage/Vault"]);
  } finally { window.close(); }
});
