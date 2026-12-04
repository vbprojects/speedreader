import { equal, ok } from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { installStoryActions, type PassageSnapshot } from "./story-actions";

test("projects macro output and routes current choices and text to live handlers", async () => {
  const { window } = new JSDOM('<div id="passages"><section class="passage">Welcome <em>home</em>.<button>Begin</button><span hidden>secret</span></section></div>');
  const doc = window.document, passage = doc.querySelector("section")!;
  let latest!: PassageSnapshot, name = "";
  passage.querySelector("button")!.onclick = () => {
    passage.innerHTML = '<label>Your name<input></label><a data-passage="next"><img alt="Forward"></a>';
    passage.querySelector("input")!.onchange = e => { name = (e.target as HTMLInputElement).value; };
  };
  const act = installStoryActions(doc, snapshot => { latest = snapshot; });
  try {
    equal(latest.text, "Welcome home.");
    const first = latest;
    ok(act(first.revision, first.controls[0].id));
    equal(act(first.revision, first.controls[0].id), false);
    equal(latest.controls[1].label, "Forward");
    ok(act(latest.revision, latest.controls[0].id, "Sam"));
    equal(name, "Sam");
    equal(latest.controls.length, 1);
    passage.insertAdjacentHTML("beforeend", "<button>Wait</button>");
    await new Promise(resolve => setTimeout(resolve, 60));
    equal(latest.controls[1].label, "Wait");
  } finally { window.close(); }
});

test("reads controls inside custom elements and preserves a live widget fallback", async () => {
  const { window } = new JSDOM('<div id="passages"><div class="passage" data-passage="Start"><player-name></player-name><canvas aria-label="Draw a rune"></canvas></div></div><div role="dialog" aria-modal="true" hidden></div>');
  const doc = window.document;
  const shadow = doc.querySelector("player-name")!.attachShadow({ mode: "open" });
  shadow.innerHTML = '<select aria-label="Name"><option>Ada</option><option>Lee</option></select>';
  let last!: PassageSnapshot, chosen = "";
  const select = shadow.querySelector("select")!;
  select.onchange = () => { chosen = select.value; };
  try {
    const act = installStoryActions(doc, snapshot => { last = snapshot; });
    ok(last.controls[2].openTwine);
    ok(act(last.revision, last.controls[1].id));
    equal(chosen, "Lee");
    shadow.append("The rune shines.");
    await new Promise(resolve => setTimeout(resolve, 60));
    equal(last.text, "The rune shines.");
  } finally { window.close(); }
});

test("sidebar actions return to the same passage and follow story menu navigation", () => {
  const { window } = new JSDOM('<aside id="ui-bar" class="stowed"><button id="ui-bar-toggle"></button><div id="ui-bar-body">Inventory<button>Glossary</button></div></aside><main id="passages"><div class="passage">Welcome</div></main>');
  const doc = window.document;
  doc.querySelector<HTMLButtonElement>("#ui-bar-toggle")!.onclick = () => doc.querySelector("#ui-bar")!.classList.remove("stowed");
  doc.querySelector<HTMLButtonElement>("#ui-bar-body button")!.onclick = () => {
    doc.querySelector("#passages")!.innerHTML = '<div class="passage">Glossary entries</div>';
  };
  let page!: PassageSnapshot;
  try {
    const act = installStoryActions(doc, next => { page = next; });
    const original = page.turn;
    equal(page.sidebar, "available");
    ok(act(page.revision, "view-sidebar"));
    equal(page.sidebar, "open");
    equal(page.text, "Inventory");
    equal(doc.querySelector("#ui-bar")!.classList.contains("stowed"), false);
    ok(act(page.revision, "view-sidebar"));
    equal(page.turn, original);
    equal(page.text, "Welcome");
    ok(act(page.revision, "view-sidebar"));
    ok(act(page.revision, page.controls[0].id));
    equal(page.text, "Glossary entries");
    equal(page.sidebar, "available");
  } finally { window.close(); }
});
