// Bundled into the isolated story frame. Debugging never sends game objects,
// passage source or executable expressions to the application.
import type { TwineEngine } from "../twine-formats";
import { passageCalls, forceResult } from "./function-results";
import { assumeBranch, harloweChecks, passageChecks, type PassageCheck } from "./passage-checks";
import { possibleDestinations } from "./passage-destinations";
import type { PassageSnapshot } from "./story-actions";

interface Passage { name?: string; title?: string; text: string }
interface DebugPanelOptions {
  css: string;
  palette: Record<string, string>;
  passages: () => Passage[];
  engine?: TwineEngine;
  render?(name: string, original?: string, replacement?: string): void | (() => void);
  variable?(name: string): unknown;
  liveTargets?: () => string[];
  currentName?: () => string | undefined;
  enter?: (name: string) => void;
}
export interface DebugRuntime {
  State: { variables: Record<string, unknown>; temporary: Record<string, unknown>; passage: string; length: number; size: number };
  Story: { filter?(predicate: () => boolean): Passage[]; lookupWith(predicate: () => boolean): Passage[] };
  Config?: { passages: { onProcess?: ((p: {title: string; text: string; tags: string[]}) => string) | null } };
  Engine: { show?(): void; play(title: string): void; backward(): boolean; forward(): boolean };
}

function jsonData(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null) return false;
  ancestors.add(value);
  const keys = Reflect.ownKeys(value).filter(key => !array || key !== "length");
  const valid = (!array || keys.length === value.length) && keys.every((key, index) => {
    const d = Object.getOwnPropertyDescriptor(value, key)!;
    return typeof key === "string" && (!array || key === String(index)) && d.enumerable && "value" in d && jsonData(d.value, ancestors);
  });
  ancestors.delete(value);
  return valid;
}

export function inspectVariable(value: unknown) {
  if (jsonData(value)) return { editable: true, text: JSON.stringify(value) };
  return { editable: false, text: Object.prototype.toString.call(value) };
}

export function createDebugPanel(doc: Document, game: DebugRuntime | undefined, snapshot: () => PassageSnapshot | undefined,
  choose: (revision: number, id: string) => boolean,
  record: (kind: string, label: string, action: () => void, value?: string) => void, closed: () => void,
  options?: DebugPanelOptions) {
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = options?.css ?? "";
  root.innerHTML = `<dialog class="story-debugger story-tools story-glass" aria-labelledby="heading">
  <header><h2 id="heading">Story debugger</h2><button id="close">Close</button></header>
  <nav aria-label="Passage history"><button id="back">Back</button> <button id="forward">Forward</button></nav>
  <section id="roll"><h3>Current screen</h3><p>Rendering again repeats passage effects and draws fresh random values. Previously stored rolls keep their values.</p><button id="reroll">Reroll current screen</button>
  <div id="condition-tools"><label>Passage conditions<select id="checks"></select></label><p id="checked"></p>
  <button id="assume">Render with this branch selected</button><button id="release">Clear forced condition</button><p id="forced"></p><p>The assumption stays active for this screen until cleared. Story variables keep their values unless passage code changes them.</p></div>
  <div id="function-tools"><label>Function calls in this passage<select id="calls"></select></label>
  <label>Return value (JSON)<input id="result" value="1"></label>
  <button id="force-result">Force function result</button><button id="clear-result">Clear function result</button>
  <p id="forced-result"></p></div></section>
  <section id="state"><h3>Variables</h3><label>Search names or values<input type="search" id="query"></label>
  <label>Story and temporary variables<select id="variables"></select></label>
  <p id="path"></p><div id="browse"><label>Object properties<select id="properties"></select></label><button id="step">Open property</button></div>
  <button id="up">Parent object</button><label>Value (JSON)<textarea id="value" rows="3"></textarea></label><button id="apply">Apply value</button></section>
  <section><h3>Passages</h3><label>Search titles or passage text<input type="search" id="search"></label>
  <label>Matching passages<select id="passages"></select></label>
  <details><summary>Passage source</summary><pre></pre></details><button id="enter">Enter selected passage</button></section>
  <section><h3 id="next-heading">Possible next passages</h3>
  <p class="story-note">Force enter skips the outgoing link’s conditions and effects. The destination runs with your current variables. Custom scripts may compute additional destinations.</p>
  <select id="next-passages" aria-labelledby="next-heading"></select>
  <div class="story-buttons"><button id="inspect-next">Inspect source</button><button id="force-next">Force enter passage</button></div></section>
  <section><h3 id="current"></h3><div id="outcomes" class="story-buttons"></div></section><output role="status"></output></dialog>`;
  root.prepend(style);
  doc.body.append(host);
  const element = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const dialog = element<HTMLDialogElement>("dialog");
  for (const [key, value] of Object.entries(options?.palette ?? {})) {
    if (key === "colorScheme") dialog.style.colorScheme = value;
    else dialog.style.setProperty(key, value);
  }
  for (const selector of ["nav", "#state"]) element(selector).hidden = !game;
  const enter = game ? (name: string) => game.Engine.play(name) : options?.enter;
  element("#enter").hidden = element("#force-next").hidden = !enter;
  const nextPassages = element<HTMLSelectElement>("#next-passages");
  let nextOrigin = "";
  const variables = element<HTMLSelectElement>("#variables"), editor = element<HTMLTextAreaElement>("#value");
  const passages = element<HTMLSelectElement>("#passages"), status = element("output[role=status]");
  let original = "", editedTurn = -1;
  let catalog = new Map<string, string>();
  const authoredTargets = new Map<string, string[]>();
  let lastActive: string | undefined;
  const activeName = () => game?.State.passage || options?.currentName?.() || snapshot()?.name;

  const bag = (name: string) => name.startsWith("$") ? (game?.State.variables ?? {}) : (game?.State.temporary ?? {});
  function option(select: HTMLSelectElement, value: string, text: string) {
    const item = doc.createElement("option");
    item.value = value; item.textContent = text; select.append(item);
  }
  const properties = element<HTMLSelectElement>("#properties");
  let path: string[] = [], rootName = "", editedOwner: object | undefined;
  function selectedProperty() {
    const name = variables.value;
    let owner: object | undefined = bag(name);
    let descriptor = Object.getOwnPropertyDescriptor(owner, name.slice(1));
    let key = name.slice(1);
    for (key of path) {
      const parent = descriptor?.value;
      owner = parent !== null && typeof parent === "object" ? parent : undefined;
      descriptor = owner && Object.getOwnPropertyDescriptor(owner, key);
    }
    return { owner, key, descriptor };
  }
  function pathLabel() {
    return variables.value + path.map(key => /^[$A-Z_][\w$]*$/i.test(key) ? "." + key : "[" + JSON.stringify(key) + "]").join("");
  }
  function editSelection() {
    if (rootName !== variables.value) { path = []; rootName = variables.value; }
    const { owner, descriptor } = selectedProperty();
    editedOwner = owner;
    const value: unknown = descriptor?.value;
    const result = descriptor && "value" in descriptor ? inspectVariable(value) : { text: descriptor ? "(accessor)" : "", editable: false };
    editor.value = original = result.text;
    editedTurn = snapshot()?.turn ?? -1;
    editor.readOnly = !result.editable || !descriptor?.writable;
    element<HTMLButtonElement>("#apply").disabled = editor.readOnly;
    element("#path").textContent = pathLabel();
    element("#up").hidden = !path.length;
    properties.replaceChildren();
    if (value !== null && typeof value === "object") {
      for (const key of Object.getOwnPropertyNames(value).sort()) {
        if (Array.isArray(value) && key === "length") continue;
        option(properties, key, key || '""');
      }
    }
    element("#browse").hidden = !properties.options.length;
  }
  element("#step").onclick = () => {
    if (properties.selectedIndex >= 0) { path.push(properties.value); editSelection(); }
  };
  element("#up").onclick = () => { path.pop(); editSelection(); };
  function listVariables() {
    if (!game) return;
    const keep = variables.value;
    const query = element<HTMLInputElement>("#query").value.trim().toLowerCase();
    variables.replaceChildren();
    for (const [prefix, values] of [["$", game.State.variables], ["_", game.State.temporary]] as const) {
      for (const key of Object.keys(values ?? {}).sort()) {
        const name = prefix + key, { editable, text } = inspectVariable(Object.getOwnPropertyDescriptor(values, key)?.value);
        if ((name + " " + text).toLowerCase().includes(query))
          option(variables, name, name + " = " + text.slice(0, 120) + (editable ? "" : " (read only)"));
      }
    }
    if (Array.from(variables.options).some(o => o.value === keep)) variables.value = keep;
    editSelection();
  }
  function preview() {
    element("pre").textContent = catalog.get(passages.value) ?? "";
    element<HTMLButtonElement>("#enter").disabled = !passages.value;
    const origin = passages.value;
    element("#next-heading").textContent = origin ? "Possible next passages from " + origin : "Possible next passages";
    if (!authoredTargets.has(origin)) authoredTargets.set(origin, possibleDestinations(origin, catalog, options?.engine ?? "SugarCube"));
    const targets = new Set(authoredTargets.get(origin));
    if (origin === activeName()) {
      for (const name of options?.liveTargets?.() ?? []) if (catalog.has(name)) targets.add(name);
    }
    const names = [...targets];
    const keep = nextOrigin === origin && nextPassages.value;
    nextOrigin = origin;
    if (names.length !== nextPassages.options.length || names.some((name, i) => nextPassages.options[i].value !== name)) {
      nextPassages.replaceChildren();
      for (const name of names) option(nextPassages, name, name);
    }
    if (!names.length) {
      nextPassages.replaceChildren();
      option(nextPassages, "", "No known outgoing passages");
    }
    nextPassages.value = keep && names.includes(keep) ? keep : names[0] ?? "";
    nextPassages.size = Math.max(1, Math.min(names.length, 6));
    nextPassages.disabled = element<HTMLButtonElement>("#inspect-next").disabled =
      element<HTMLButtonElement>("#force-next").disabled = !names.length;
  }
  function search(preferred?: string) {
    const query = element<HTMLInputElement>("#search").value.trim().toLowerCase();
    const keep = preferred || passages.value || activeName() || "";
    passages.replaceChildren();
    for (const [name, source] of catalog) {
      if (name.toLowerCase().includes(query) || source.toLowerCase().includes(query)) option(passages, name, name);
    }
    if (Array.from(passages.options).some(o => o.value === keep)) passages.value = keep;
    preview();
  }
  function attempt(action: () => void) {
    try { status.textContent = ""; action(); }
    catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
  }
  let forced: { name: string; check?: PassageCheck; fn?: { name: string; json: string }; release(): void } | undefined;
  function release() { forced?.release(); forced = undefined; }
  function refresh() {
    if (forced && activeName() !== forced.name) release();
    if (!dialog.open) return;
    if (game) {
      element<HTMLButtonElement>("#back").disabled = game.State.length <= 1;
      element<HTMLButtonElement>("#forward").disabled = game.State.length >= game.State.size;
    }
    const name = activeName();
    if (lastActive !== name && name && !element<HTMLInputElement>("#search").value && catalog.has(name)) passages.value = name;
    lastActive = name;
    updateChecks(name);
    element("#forced").textContent = forced?.check ? "Forced: " + forced.check.expression : "";
    element("#release").hidden = !forced?.check;
    element("#forced-result").textContent = forced?.fn ? forced.fn.name + " returns " + forced.fn.json : "";
    element("#clear-result").hidden = !forced?.fn;
    preview();
    element("#current").textContent = name ? "Outcomes in " + name : "Current outcomes";
    const list = element("#outcomes"), page = snapshot();
    list.replaceChildren();
    for (const c of page?.controls ?? []) {
      if (c.value !== undefined || c.openTwine || page?.sidebar === "open") continue;
      const button = doc.createElement("button");
      button.textContent = c.label;
      button.onclick = () => attempt(() => {
        record("debug-outcome", c.label, () => {
          if (!choose(page!.revision, c.id)) throw new Error("This outcome has changed. Choose a current outcome.");
        });
        listVariables(); refresh();
      });
      list.append(button);
    }
    if (!list.childElementCount) list.textContent = "No selectable outcomes in the current view.";
  }
  element("#apply").onclick = () => attempt(() => {
    const name = pathLabel(), { owner, descriptor, key } = selectedProperty();
    if (!name || !owner || owner !== editedOwner || !descriptor?.writable || editor.readOnly || editedTurn !== (snapshot()?.turn ?? -1) || inspectVariable(descriptor.value).text !== original) {
      listVariables(); throw new Error("The story changed. Review the current value and try again.");
    }
    const next: unknown = JSON.parse(editor.value);
    if (!jsonData(next)) throw new Error("Enter a finite JSON value.");
    record("debug-variable", name, () => { Object.defineProperty(owner, key, { ...descriptor, value: next }); }, editor.value);
    listVariables(); refresh(); status.textContent = "Updated " + name + ".";
  });
  const checkSelect = element<HTMLSelectElement>("#checks");
  let checks: PassageCheck[] = [], checkSource: string | undefined;
  function checkedValues() {
    const check = checks[checkSelect.selectedIndex];
    element("#checked").textContent = check?.refs.map(ref => {
      if (!game) {
        const value = options?.variable?.(ref);
        return ref + " = " + (value === undefined ? "unavailable" : inspectVariable(value).text.slice(0, 120));
      }
      let value: unknown = bag(ref);
      for (const part of ref.slice(1).split(".")) {
        value = value == null ? undefined : Object.getOwnPropertyDescriptor(Object(value), part)?.value;
      }
      return ref + " = " + (value === undefined ? "unset or unavailable" : inspectVariable(value).text.slice(0, 120));
    }).join(", ") || "";
    element<HTMLButtonElement>("#assume").disabled = !check || (!options?.render && !(game?.Config?.passages && game.Engine.show));
  }
  function updateChecks(name: string | undefined) {
    const source = name && catalog.get(name);
    if (source !== checkSource) {
      checkSource = source;
      checks = source ? game ? passageChecks(source) : options?.engine === "Harlowe" ? harloweChecks(source) : [] : [];
      const callSelect = element<HTMLSelectElement>("#calls");
      callSelect.replaceChildren();
      const names = new Set(passageCalls(source ?? "", options?.engine === "Harlowe").map(call => call.name));
      for (const fn of names) option(callSelect, fn, fn);
      if (!names.size) option(callSelect, "", "No supported calls found");
      element<HTMLButtonElement>("#force-result").disabled = !names.size;
      checkSelect.replaceChildren();
      checks.forEach((check, i) => option(checkSelect, String(i), check.expression));
      if (!checks.length) option(checkSelect, "", "No passage conditions found");
    }
    checkedValues();
  }
  checkSelect.onchange = checkedValues;
  element("#roll").hidden = !game?.Engine.show && !enter;
  element("#condition-tools").hidden = !game && options?.engine !== "Harlowe";
  element("#reroll").onclick = () => attempt(() => {
    const name = activeName();
    if (!name) return;
    record("debug-reroll", name, () => game?.Engine.show ? game.Engine.show() : options?.render ? options.render(name) : enter?.(name));
    listVariables(); refresh();
  });
  element("#function-tools").hidden = !(options?.render || (game?.Config?.passages && game.Engine.show));
  function renderOverrides(kind: string, label: string, check?: PassageCheck, fn?: { name: string; json: string }) {
    const name = activeName(), config = game?.Config?.passages;
    if (!name || name !== lastActive || !checkSource) throw new Error("Review the current passage first.");
    const source = checkSource;
    let replacement = check ? assumeBranch(source, check) : source;
    if (fn) {
      const harlowe = options?.engine === "Harlowe";
      replacement = forceResult(replacement, passageCalls(replacement, harlowe), fn.name, fn.json, harlowe);
    }
    release();
    record(kind, label, () => {
      if (!check && !fn) {
        if (options?.render) options.render(name); else game?.Engine.show?.();
        return;
      }
      if (options?.render) {
        const restore = options.render(name, source, replacement);
        if (restore) forced = { name, check, fn, release: restore };
      } else {
        if (!config || !game?.Engine.show) throw new Error("This engine cannot force this condition.");
        const prior = config.onProcess;
        let applied = false;
        const override: NonNullable<typeof prior> = passage => {
          if (passage.title !== name || activeName() !== name || passage.text !== source) return prior ? prior(passage) : passage.text;
          applied = true;
          return prior ? prior({ ...passage, text: replacement }) : replacement;
        };
        config.onProcess = override;
        forced = { name, check, fn, release() { if (config.onProcess === override) config.onProcess = prior; } };
        try {
          game.Engine.show();
          if (!applied) throw new Error("The engine did not process the selected passage.");
        } catch (error) { release(); throw error; }
      }
    });
    listVariables(); refresh();
  }
  element("#assume").onclick = () => attempt(() => {
    const check = checks[checkSelect.selectedIndex];
    if (check) renderOverrides("debug-condition", check.expression, check, forced?.fn);
  });
  element("#release").onclick = () => attempt(() => renderOverrides("debug-clear-condition", "Clear condition", undefined, forced?.fn));
  element("#force-result").onclick = () => attempt(() => {
    const name = element<HTMLSelectElement>("#calls").value;
    const json = element<HTMLInputElement>("#result").value.trim();
    if (name) renderOverrides("debug-function", name + " = " + json, forced?.check, { name, json });
  });
  element("#clear-result").onclick = () => attempt(() => renderOverrides("debug-clear-function", "Clear result", forced?.check));
  function navigateHistory(direction: "backward" | "forward") {
    attempt(() => {
      record("debug-history", direction, () => {
        if (!game?.Engine[direction]()) throw new Error("That history turn is no longer available.");
      });
      listVariables();
      refresh();
    });
  }
  element("#back").onclick = () => navigateHistory("backward");
  element("#forward").onclick = () => navigateHistory("forward");
  function jump(name: string, kind: string) {
    if (!enter || !catalog.has(name)) return;
    attempt(() => {
      record(kind, name, () => enter(name));
      element<HTMLInputElement>("#search").value = "";
      search(name);
      listVariables(); refresh();
    });
  }
  element("#enter").onclick = () => jump(passages.value, "debug-passage");
  element("#force-next").onclick = () => jump(nextPassages.value, "debug-force-passage");
  element("#inspect-next").onclick = () => {
    const name = nextPassages.value;
    if (!catalog.has(name)) return;
    element<HTMLInputElement>("#search").value = "";
    search(name);
    element<HTMLDetailsElement>("details").open = true;
    passages.focus();
  };
  element("#query").oninput = listVariables;
  variables.onchange = editSelection;
  element("#search").oninput = () => search();
  passages.onchange = preview;
  element("#close").onclick = () => dialog.close();
  dialog.onclose = closed;
  for (const type of ["keydown", "keyup", "click", "change"]) root.addEventListener(type, event => event.stopPropagation());
  return { host, refresh, close: () => dialog.close(), open() {
    const all = (game ? game.Story.filter?.(() => true) ?? game.Story.lookupWith(() => true) : options?.passages() ?? [])
      .map(p => ({ name: (p.name ?? p.title)!, text: p.text })).sort((a,b) => a.name.localeCompare(b.name));
    catalog = new Map(all.map(p => [p.name, p.text]));
    authoredTargets.clear();
    lastActive = undefined;
    dialog.showModal();
    status.textContent = "";
    listVariables(); search(); refresh(); element(game ? "#query" : "#search").focus();
  } };
}
