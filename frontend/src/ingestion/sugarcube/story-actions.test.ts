import { equal, ok, throws } from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { installStoryActions, validPassage, type PassageSnapshot } from "./story-actions";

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
    equal(latest.controls[0].answered, true);
    passage.insertAdjacentHTML("beforeend", "<button>Wait</button>");
    await new Promise(resolve => setTimeout(resolve, 60));
    equal(latest.controls[2].label, "Wait");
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

test("Snowman navigation reuses its DOM root but invalidates the old turn and its controls", () => {
  const { window } = new JSDOM('<tw-story><tw-passage><a data-passage="Next">Go</a></tw-passage></tw-story>');
  const root = window.document.querySelector("tw-passage")!;
  const history = [1];
  Object.assign(window, { passage: { name: "Start" }, story: { history } });
  const link = root.querySelector("a")!;
  link.onclick = () => {
    Object.assign(window, { passage: { name: "Next" } });
    history.push(2);
    root.innerHTML = 'Next page <button>Go</button>';
  };
  let page!: PassageSnapshot;
  try {
    const act = installStoryActions(window.document, next => { page = next; }, "Snowman");
    const first = page;
    ok(act(first.revision, first.controls[0].id));
    ok(page.turn > first.turn);
    equal(page.name, "Next"); equal(page.text, "Next page");
    equal(act(first.revision, first.controls[0].id), false);
    equal(act(page.revision, first.controls[0].id), false);
  } finally { window.close(); }
});

test("Harlowe gesture links and reveals operate on the current rendered passage", () => {
  const { window } = new JSDOM('<tw-story><tw-transition-container class="transition-out"><tw-passage>Old</tw-passage></tw-transition-container><tw-passage>Door <tw-expression class="enchantment-dblclick"><tw-link>Knock</tw-link></tw-expression></tw-passage></tw-story>');
  const doc = window.document;
  doc.querySelector("tw-link")!.addEventListener("dblclick", event => (event.target as Element).replaceWith("opens"));
  let page!: PassageSnapshot;
  try {
    const act = installStoryActions(doc, next => { page = next; }, "Harlowe");
    equal(page.text, "Door"); equal(page.controls[0].label, "Knock");
    const first = page.turn;
    ok(act(page.revision, page.controls[0].id));
    equal(page.turn, first); equal(page.text, "Door opens");
  } finally { window.close(); }
});

test("projects bounded numeric fields, multiple selections, disclosures and private-widget fallback", () => {
  const { window } = new JSDOM(`<div id="page"><article><div>
    <input aria-label="Count" type="number" min="2" max="8" step="2" value="2">
    <select multiple aria-label="Kit"><option selected>Map</option><option>Lamp</option><optgroup disabled><option>Key</option></optgroup></select>
    <details><summary>Clue</summary><p>Hidden answer</p></details><input type="password" value="secret">
    <textarea aria-label="Notes"></textarea></div></article></div>`);
  const doc = window.document;
  let page!: PassageSnapshot;
  const changes: string[] = [];
  doc.addEventListener("change", e => changes.push((e.target as HTMLInputElement).value));
  try {
    const act = installStoryActions(doc, next => { page = next; }, "Chapbook");
    const control = (label: string) => page.controls.find(c => c.label === label)!;
    equal(control("Count").field?.step, "2");
    throws(() => act(page.revision, control("Count").id, "3"));
    equal(doc.querySelector("input")!.value, "2"); equal(changes.length, 0);
    ok(act(page.revision, control("Count").id, "6"));
    equal(control("Count").answered, true);
    ok(act(page.revision, control("Count").id, "4"));
    ok(act(page.revision, control("Kit · Select Lamp").id));
    ok(control("Kit · Deselect Lamp")); equal(doc.querySelector("select")!.selectedOptions.length, 2);
    ok(!JSON.stringify(page).includes("secret")); ok(!JSON.stringify(page).includes("Key"));
    ok(page.controls.some(c => c.openTwine)); ok(!page.text.includes("Hidden answer"));
    ok(act(page.revision, control("Clue").id)); ok(page.text.includes("Hidden answer"));
    ok(act(page.revision, control("Notes").id, "a\nb"));
    equal(doc.querySelector("textarea")!.value, "a\nb");
    equal(changes.join("|"), "6|4|Map|a\nb");
    ok(validPassage(page));
    equal(validPassage({ ...page, controls: [{ id: "c1", label: "Bad", value: "", field: { type: "file" } }] }), false);
  } finally { window.close(); }
});

test("a Chapbook footer opens its custom save overlay and returns to the same passage", () => {
  const { window } = new JSDOM(`<div id="page"><article>Room</article>
    <footer><p onclick="">Saves</p><div hidden style="position:fixed"><button>Close</button></div></footer></div>`);
  const doc = window.document, panel = doc.querySelector("footer div") as HTMLElement;
  const close = doc.querySelector("button")!;
  const rect = { top: 0, left: 0, right: 1024, bottom: 768 };
  panel.getBoundingClientRect = () => rect as DOMRect;
  for (const control of doc.querySelectorAll<HTMLElement>("footer p, footer button")) {
    Object.defineProperty(control, "getClientRects", { value: () => control.closest("[hidden]") ? [] : [rect] });
  }
  doc.querySelector("p")!.onclick = () => { panel.hidden = false; };
  close.onclick = () => { panel.hidden = true; };
  let current!: PassageSnapshot;
  try {
    const act = installStoryActions(doc, snapshot => { current = snapshot; }, "Chapbook");
    const turn = current.turn;
    equal(current.controls[0].label, "Saves");
    equal(current.controls[0].menuOnly, true);
    ok(act(current.revision, current.controls[0].id));
    equal(current.publishedScreen, true);
    equal(current.controls[0].label, "Close");
    ok(act(current.revision, current.controls[0].id));
    equal(current.publishedScreen, undefined);
    equal(current.turn, turn);
  } finally { window.close(); }
});
