// Runs inside the opaque frame. Only plain text, field descriptions and opaque
// control IDs leave the story. All events are delivered to the author's live DOM.
import { INPUT_TYPES, isInputField, type InputField } from "../../interactions/input-field";
import type { TwineEngine } from "../twine-formats";

export interface StoryControl {
  id: string;
  label: string;
  value?: string;
  field?: InputField;
  answered?: true;
  openTwine?: boolean;
  menuOnly?: true;
}
export interface PassageSnapshot {
  turn: number;
  revision: number;
  name?: string;
  text: string;
  controls: StoryControl[];
  sidebar?: "available" | "open";
  publishedScreen?: true;
}

export function validPassage(value: unknown): value is PassageSnapshot {
  const p = value as Partial<PassageSnapshot> | null;
  return !!p && Number.isSafeInteger(p.turn) && Number.isSafeInteger(p.revision)
    && (p.name === undefined || typeof p.name === "string" && p.name.length <= 4096)
    && (p.publishedScreen === undefined || p.publishedScreen === true)
    && (p.sidebar === undefined || p.sidebar === "available" || p.sidebar === "open")
    && typeof p.text === "string" && p.text.length <= 500000
    && Array.isArray(p.controls) && p.controls.length <= 256
    && p.controls.every(c => c && typeof c.id === "string" && /^c\d+$/.test(c.id)
      && typeof c.label === "string" && c.label.length > 0 && c.label.length <= 1024
      && (c.menuOnly === undefined || c.menuOnly === true)
      && (c.openTwine === undefined || c.openTwine === true && c.value === undefined)
      && (c.value === undefined || typeof c.value === "string" && c.value.length <= 32768)
      && (c.answered === undefined || c.answered === true && c.value !== undefined)
      && (c.field === undefined || c.value !== undefined && isInputField(c.field)))
    && new Set(p.controls.map(c => c.id)).size === p.controls.length;
}

const passageSelectors: Record<TwineEngine, string> = {
  SugarCube: "#passages .passage",
  Sugarcane: "#passages .passage",
  Jonah: "#passages .passage",
  Harlowe: "tw-story tw-passage",
  Chapbook: "#page article",
  Snowman: "tw-story tw-passage, #main .passage",
};

function storyPassage(doc: Document, engine: TwineEngine) {
  const nodes = doc.querySelectorAll<HTMLElement>(passageSelectors[engine]);
  // Jonah keeps earlier passages. Harlowe and SugarCube can animate the
  // outgoing passage alongside the new one.
  return Array.from(nodes).reverse().find(node => !node.closest(".transition-out,.passage-out,[hidden]"));
}

export function renderedDestinations(doc: Document, engine: TwineEngine): string[] {
  const passage = storyPassage(doc, engine);
  return Array.from(passage?.querySelectorAll<HTMLElement>("[data-passage], [data-cb-go]") ?? [],
    node => node.dataset.passage || node.dataset.cbGo || "");
}

function passageInfo(doc: Document, engine: TwineEngine, node: HTMLElement) {
  const win = doc.defaultView as Window & {
    passage?: { name?: string };
    story?: { history?: unknown[] };
    engine?: { state?: { get(key: string): unknown } };
  };
  if (engine === "Snowman") return { name: win.passage?.name, visit: win.story?.history?.length };
  if (engine === "Chapbook") {
    const name = win.engine?.state?.get("passage.name");
    return { name: typeof name === "string" ? name : undefined };
  }
  return { name: node.dataset.passage || node.id.replace(/^passage-?/i, "") || undefined };
}

const clickable = [
  "a[href]", "button", "summary", "[data-passage]", "[onclick]", '[tabindex="0"]',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]', '[role="menuitem"]',
  "tw-link", "tw-icon", "tw-enchantment.enchantment-link", ".enchantment-clickblock", ".internalLink", "[data-cb-go]",
  'tw-enchantment[class*="enchantment-mouse"]', 'tw-enchantment[class*="enchantment-dblclick"]',
].join(",");

export function installStoryActions(doc: Document, publish: (snapshot: PassageSnapshot) => void, engine: TwineEngine = "SugarCube") {
  const win = doc.defaultView!;
  let revision = 0, turn = 0, previous = "", nextId = 0;
  const turns = new WeakMap<Element, { key: string; turn: number }>();
  let sidebarFor: Element | undefined;
  let previousSidebar: PassageSnapshot["sidebar"];
  const ids = new WeakMap<Element, string>();
  const answered = new WeakMap<Element, string>();
  const targets = new Map<string, HTMLElement>();

  function storySidebar() {
    const bar = engine === "SugarCube" ? doc.querySelector<HTMLElement>("#ui-bar") : null;
    return bar && !bar.hidden && win.getComputedStyle(bar).display !== "none" ? bar : null;
  }
  // Chromium can suspend CSS transitions in the offscreen game frame.
  if (engine === "SugarCube") {
    const style = doc.createElement("style");
    style.textContent = "#ui-bar[data-reader-sidebar], #ui-bar[data-reader-sidebar] * {transition:none!important}";
    doc.head.append(style);
  }
  function controlId(node: HTMLElement) {
    let id = ids.get(node);
    if (!id) { id = "c" + ++nextId; ids.set(node, id); }
    targets.set(id, node);
    return id;
  }
  function labelFor(node: HTMLElement) {
    const input = node as HTMLInputElement;
    const labelledBy = node.getAttribute("aria-labelledby")?.split(/\s+/).map(id => doc.getElementById(id)?.textContent).filter(Boolean).join(" ");
    return (node.getAttribute("aria-label") || labelledBy || input.labels?.[0]?.textContent?.trim()
      || node.getAttribute("alt") || (node.localName === "tw-icon" && node.title) || node.querySelector("img")?.alt
      || (!node.matches("input,textarea,select,[contenteditable]") && node.textContent?.trim())
      || node.title || node.dataset.passage || input.placeholder || input.name
      || (node.matches('input[type=button],input[type=submit]') && input.value) || node.localName).trim() || "Continue";
  }
  function isVisible(node: HTMLElement) {
    return !node.closest('[hidden],[inert],[aria-hidden="true"]')
      && node.getClientRects().length > 0 && win.getComputedStyle(node).visibility === "visible";
  }
  function coveringPanel(story?: HTMLElement) {
    // An inert embedding frame cannot hit-test the story. Look for visible
    // controls in a fixed panel that covers the centre of the game viewport.
    const checked = new Set<HTMLElement>();
    for (const control of doc.querySelectorAll<HTMLElement>("button, input, select, a, [onclick], [role=button]")) {
      if (control.closest("#ui-bar") || !isVisible(control)) continue;
      let node = control.parentElement;
      while (node && node !== doc.body && !checked.has(node) && !node.contains(story ?? null)) {
        checked.add(node);
        if (win.getComputedStyle(node).position === "fixed") {
          const rect = node.getBoundingClientRect();
          if (rect.left <= win.innerWidth / 2 && rect.right >= win.innerWidth / 2
            && rect.top <= win.innerHeight / 2 && rect.bottom >= win.innerHeight / 2) return node;
        }
        node = node.parentElement;
      }
    }
  }
  function refresh(force = false) {
    const story = storyPassage(doc, engine);
    // A story can mount its save manager beside the passage or inside it.
    // Keep the actual layout, nested dialogs and trusted file-picker gestures.
    const popover = win.CSS?.supports("selector(:popover-open)") ? ", :popover-open" : "";
    const dialog = Array.from(doc.querySelectorAll<HTMLElement>(
      '#ui-dialog.open, tw-dialog, dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal.show, .modal.open' + popover
    )).reverse().find(isVisible) ?? coveringPanel(story);
    const bar = storySidebar();
    if (!bar || story !== sidebarFor) sidebarFor = undefined;
    if (!sidebarFor && bar?.hasAttribute("data-reader-sidebar")) bar.removeAttribute("data-reader-sidebar");
    const showingSidebar = !!sidebarFor && !dialog;
    const root = dialog ?? (showingSidebar ? bar : story);
    targets.clear();
    if (!root) return;
    const info = story && passageInfo(doc, engine, story);
    // Snowman rewrites a persistent passage element. Chapbook replaces the
    // body inside its article, including on a revisit to the same passage.
    const identity = engine === "Chapbook" && root === story ? root.lastElementChild ?? root : root;
    const key = JSON.stringify([info?.name, info?.visit]);
    if (turns.get(identity)?.key !== key) turns.set(identity, { key, turn: ++turn });
    const sidebar = bar && !dialog ? showingSidebar ? "open" as const : "available" as const : undefined;
    const controls: StoryControl[] = [];
    const chunks: string[] = [];

    function walk(node: Node) {
      if (node.nodeType === 3) { chunks.push(node.textContent ?? ""); return; }
      if (!(node instanceof win.HTMLElement)) return;
      if (showingSidebar && node.id === "ui-bar-toggle") return;
      if (node.matches("script,style,template,noscript,[hidden],[inert],[aria-hidden=true],input[type=hidden]")) return;
      const style = win.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return;

      if (node instanceof win.HTMLSelectElement) {
        if (node.matches(":disabled,[aria-disabled=true]")) return;
        const label = labelFor(node);
        for (const option of node.options) {
          if (option.disabled || option.closest("optgroup[disabled], [hidden]")) continue;
          const name = option.label || option.value || "Option";
          const choice = node.multiple ? (option.selected ? "Deselect " : "Select ") + name : name;
          controls.push({ id: controlId(option), label: (label === "select" ? choice : label + " · " + choice).slice(0, 1024) });
        }
        chunks.push(" ");
        return;
      }

      const input = node instanceof win.HTMLInputElement || node instanceof win.HTMLTextAreaElement ? node : undefined;
      const fieldType = input && INPUT_TYPES.find(type => input.type === type);
      const widget = node.matches('canvas,iframe,video[controls],audio[controls],[contenteditable]:not([contenteditable=false])')
        || !!input && !fieldType && !input.matches('input[type=button],input[type=submit],input[type=reset],input[type=image],input[type=checkbox],input[type=radio]');
      if (node !== root && (widget || input || node.onclick || node.matches(clickable))) {
        if (node.matches(":disabled,[aria-disabled=true]")) return;
        let label = labelFor(node);
        if (fieldType && input) {
          if (input.readOnly) { chunks.push(input.value); return; }
          const field: InputField = { type: fieldType, required: input.required };
          if (input instanceof win.HTMLInputElement) {
            if (input.min) field.min = input.min.slice(0, 64);
            if (input.max) field.max = input.max.slice(0, 64);
            if (input.step) field.step = input.step.slice(0, 64);
          }
          controls.push({ id: controlId(node), label: label.slice(0, 1024), field, value: input.value.slice(0, 32768),
            ...(answered.get(node) === input.value && { answered: true }) });
        } else {
          if (node instanceof win.HTMLInputElement && node.type === "checkbox") label = (node.checked ? "Uncheck " : "Check ") + label;
          if (widget) label = "Open in Twine · " + label;
          controls.push({ id: controlId(node), label: label.slice(0, 1024), ...(widget && { openTwine: true }) });
        }
        chunks.push(" ");
        return;
      }

      const block = node.matches("br,p,div,section,h1,h2,h3,h4,h5,h6,li,blockquote,tr");
      if (block) chunks.push("\n\n");
      if (node.matches("img") && node.getAttribute("alt")) chunks.push(node.getAttribute("alt")!);
      if (node.shadowRoot) observer.observe(node.shadowRoot, observeOptions);
      if (node instanceof win.HTMLDetailsElement && !node.open) {
        const summary = node.querySelector(":scope > summary");
        if (summary) walk(summary);
      } else {
        const assigned = node instanceof win.HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
        for (const child of assigned.length ? assigned : node.shadowRoot?.childNodes ?? node.childNodes) walk(child);
      }
      if (block) chunks.push("\n\n");
    }
    walk(root);
    if (root === story) {
      // Chapbook footers and custom StoryInterface menus sit outside the passage.
      const menuControls = doc.querySelectorAll<HTMLElement>(
        ":is(header,footer,nav,aside,[data-passage]) :is(button,a[href],[onclick],[role=button],[role=link],[data-save])");
      for (const control of menuControls) {
        if (root.contains(control) || control.closest("#ui-bar, #passages") || control.matches(":disabled,[aria-disabled=true]") || !isVisible(control)) continue;
        controls.push({ id: controlId(control), label: labelFor(control).slice(0, 1024), menuOnly: true });
      }
    }
    const text = chunks.join("").replace(/[^\S\n]+/g, " ").replace(/\n\s*\n/g, "\n\n").trim();
    const withinLimits = text.length <= 500000 && controls.length <= 256;
    if (!withinLimits) targets.clear();
    const data = { turn: turns.get(identity)!.turn, name: info?.name?.slice(0, 4096), sidebar,
      ...(dialog && { publishedScreen: true as const }),
      text: withinLimits ? text : "", controls: withinLimits ? controls : [] };
    // The sidebar can finish fading in after the passage is already readable.
    // Announce its availability without invalidating otherwise identical actions.
    const signature = JSON.stringify({ ...data, sidebar: showingSidebar });
    if (!force && signature === previous && sidebar === previousSidebar) return;
    if (force || signature !== previous) revision++;
    previous = signature;
    previousSidebar = sidebar;
    publish({ ...data, revision });
  }

  let timer: number | undefined;
  function schedule() {
    if (timer !== undefined) return;
    timer = win.setTimeout(() => { timer = undefined; refresh(); }, 30);
  }
  const observeOptions = { childList: true, subtree: true, attributes: true, characterData: true };
  const observer = new win.MutationObserver(schedule);
  observer.observe(doc.body, observeOptions);
  for (const type of ["input", "change", "transitionend", "animationend", "toggle"]) doc.addEventListener(type, schedule, true);
  refresh();
  return (expected: number, id: string, value?: string) => {
    refresh();
    if (expected !== revision) return false;
    if (id === "view-sidebar") {
      const bar = storySidebar();
      if (!bar) return false;
      if (sidebarFor) sidebarFor = undefined;
      else {
        bar.setAttribute("data-reader-sidebar", "");
        if (bar.classList.contains("stowed")) bar.querySelector<HTMLElement>("#ui-bar-toggle")?.click();
        sidebarFor = storyPassage(doc, engine);
      }
    } else {
      const control = targets.get(id);
      if (!control?.isConnected) return false;
      if (control instanceof win.HTMLOptionElement) {
        const select = control.closest("select");
        if (!select || value !== undefined) return false;
        control.selected = select.multiple ? !control.selected : true;
        select.dispatchEvent(new win.Event("input", { bubbles: true }));
        select.dispatchEvent(new win.Event("change", { bubbles: true }));
      } else if ((control instanceof win.HTMLInputElement || control instanceof win.HTMLTextAreaElement) && INPUT_TYPES.some(type => type === control.type)) {
        if (typeof value !== "string" || value.length > 32768 || control.readOnly) return false;
        const probe = control.cloneNode() as typeof control;
        probe.value = value;
        if (probe.value !== value || !probe.checkValidity() || control.maxLength >= 0 && value.length > control.maxLength) {
          throw new Error(probe.validationMessage || "Enter a value within this field’s limits.");
        }
        control.value = value;
        control.dispatchEvent(new win.Event("input", { bubbles: true }));
        control.dispatchEvent(new win.Event("change", { bubbles: true }));
        // SugarCube's textbox and numberbox handle Enter separately from
        // change, e.g. to follow an optional destination passage.
        if (engine === "SugarCube" && control.matches(".macro-textbox,.macro-numberbox") && control.isConnected) {
          control.dispatchEvent(new win.KeyboardEvent("keypress", { key: "Enter", keyCode: 13, charCode: 13, bubbles: true, cancelable: true }));
        }
        answered.set(control, value);
      } else {
        if (value !== undefined) return false;
        const gesture = engine === "Harlowe" && ["dblclick", "mouseover", "mouseout"].find(event =>
          control.closest(`.enchantment-${event},.enchantment-${event}block`));
        if (gesture) control.dispatchEvent(new win.MouseEvent(gesture, { bubbles: true, cancelable: true }));
        else control.click();
      }
    }
    refresh(true);
    return true;
  };
}
