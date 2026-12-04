// This module is also bundled into the opaque story frame. Only plain text,
// labels and opaque control IDs leave the frame. DOM nodes stay in the game.
export interface StoryControl {
  id: string;
  label: string;
  value?: string;
  openTwine?: boolean;
}
export interface PassageSnapshot {
  turn: number;
  revision: number;
  text: string;
  controls: StoryControl[];
  sidebar?: "available" | "open";
}

export function validPassage(value: unknown): value is PassageSnapshot {
  const p = value as Partial<PassageSnapshot> | null;
  return !!p && Number.isSafeInteger(p.turn) && Number.isSafeInteger(p.revision)
    && (p.sidebar === undefined || p.sidebar === "available" || p.sidebar === "open")
    && typeof p.text === "string" && p.text.length <= 500000
    && Array.isArray(p.controls) && p.controls.length <= 256
    && p.controls.every(c => c && typeof c.id === "string" && /^c\d+$/.test(c.id)
      && typeof c.label === "string" && c.label.length > 0 && c.label.length <= 1024
      && (c.openTwine === undefined || c.openTwine === true)
      && (c.value === undefined || typeof c.value === "string" && c.value.length <= 32768));
}

export function installStoryActions(doc: Document, publish: (snapshot: PassageSnapshot) => void) {
  const win = doc.defaultView!;
  let revision = 0, turn = 0, previous = "", nextId = 0;
  const turns = new WeakMap<Element, number>();
  let sidebarFor: Element | undefined;
  // Chromium can suspend CSS transitions in the offscreen game frame.
  // Resolve sidebar visibility immediately when projecting its live controls.
  const sidebarStyle = doc.createElement("style");
  sidebarStyle.textContent = "#ui-bar[data-reader-sidebar], #ui-bar[data-reader-sidebar] * {transition:none!important}";
  doc.head.append(sidebarStyle);
  function storySidebar() {
    const bar = doc.querySelector<HTMLElement>("#ui-bar");
    return bar && !bar.hidden && win.getComputedStyle(bar).display !== "none" ? bar : null;
  }
  const ids = new WeakMap<Element, string>();
  const answered = new WeakSet<Element>();
  const targets = new Map<string, HTMLElement>();
  function refresh(force = false) {
    const passages = doc.querySelectorAll("#passages .passage:not(.passage-out)");
    const dialog = Array.from(doc.querySelectorAll("#ui-dialog.open,dialog[open],[role=dialog][aria-modal=true]"))
      .find(element => element.getClientRects().length && win.getComputedStyle(element).visibility !== "hidden");
    const storyPassage = passages[passages.length - 1];
    const bar = storySidebar();
    if (!bar || storyPassage !== sidebarFor) sidebarFor = undefined;
    if (!sidebarFor && bar?.hasAttribute("data-reader-sidebar")) bar.removeAttribute("data-reader-sidebar");
    const showingSidebar = !!sidebarFor && !dialog;
    const passage = dialog ?? (showingSidebar ? bar : storyPassage);
    if (!passage) return;
    if (!turns.has(passage)) turns.set(passage, ++turn);
    const sidebar = bar && !dialog ? showingSidebar ? "open" as const : "available" as const : undefined;
    const controls: StoryControl[] = [];
    const chunks: string[] = [];
    targets.clear();
    function controlId(node: HTMLElement) {
      let id = ids.get(node);
      if (!id) {
        id = "c" + ++nextId;
        ids.set(node, id);
      }
      targets.set(id, node);
      return id;
    }
    function walk(node: Node) {
      if (node.nodeType === 3) { chunks.push(node.textContent ?? ""); return; }
      if (!(node instanceof win.HTMLElement)) return;
      if (showingSidebar && node.id === "ui-bar-toggle") return;
      if (node.matches("script,style,template,[hidden],[aria-hidden=true],input[type=hidden]")) return;
      const style = win.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return;
      if (node instanceof win.HTMLSelectElement && !node.multiple && !node.disabled) {
        const label = node.labels?.[0]?.innerText?.trim() || node.getAttribute("aria-label") || node.name;
        for (const option of node.options) {
          if (option.matches(":disabled") || option.hidden) continue;
          const text = [label, option.label || option.value].filter(Boolean).join(" · ");
          controls.push({ id: controlId(option), label: (text || "Select option").slice(0, 1024) });
        }
        return;
      }
      const widget = node.matches("canvas,iframe,select,video[controls],audio[controls],[contenteditable=true],input")
        && !node.matches('input:not([type]),input[type=text],input[type=search],input[type=button],input[type=submit],input[type=checkbox],input[type=radio]');
      if (node !== passage && (widget || node.onclick || node.matches('a[href],button,input,select,textarea,[role=button],[role=link],[data-passage],[onclick],[tabindex="0"]'))) {
        if (node.matches(':disabled,[aria-disabled=true]') || answered.has(node)) return;
        const field = node.matches('textarea,input:not([type]),input[type=text],input[type=search]');
        const input = node as HTMLInputElement;
        const label = node.getAttribute("aria-label") || input.labels?.[0]?.textContent?.trim()
          || (!widget && node.textContent?.trim()) || node.querySelector("img")?.alt || node.title || node.dataset.passage
          || input.placeholder || input.name || input.value || (widget ? node.localName : "Continue");
        const id = controlId(node);
        controls.push({ id, label: (widget ? "Open in Twine · " + label : label).slice(0, 1024), ...(widget && { openTwine: true }), ...(field && { value: input.value.slice(0, 32768) }) });
        chunks.push(" ");
        return;
      }
      const block = node.matches("br,p,div,section,h1,h2,h3,h4,li,blockquote,tr");
      if (block) chunks.push("\n\n");
      if (node.matches("img") && node.getAttribute("alt")) chunks.push(node.getAttribute("alt")!);
      if (node.shadowRoot) observer.observe(node.shadowRoot, observeOptions);
      for (const child of node.shadowRoot?.childNodes ?? node.childNodes) walk(child);
      if (block) chunks.push("\n\n");
    }
    walk(passage);
    const text = chunks.join("").replace(/[^\S\n]+/g," ").replace(/\n\s*\n/g,"\n\n").trim();
    const withinLimits = text.length <= 500000 && controls.length <= 256;
    const data = { turn: turns.get(passage)!, sidebar, revision, text: withinLimits ? text : "", controls: withinLimits ? controls : [] };
    if (!withinLimits) targets.clear();
    const signature = JSON.stringify([data.turn, sidebar, data.text, data.controls]);
    if (!force && signature === previous) return;
    previous = signature;
    publish({ ...data, revision: ++revision });
  }
  let timer: number | undefined;
  function schedule() {
    if (timer !== undefined) return;
    timer = win.setTimeout(() => { timer = undefined; refresh(); }, 30);
  }
  const observeOptions = { childList: true, subtree: true, attributes: true, characterData: true };
  const observer = new win.MutationObserver(schedule);
  observer.observe(doc.body, observeOptions);
  doc.addEventListener("change", schedule);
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
        const passages = doc.querySelectorAll("#passages .passage:not(.passage-out)");
        sidebarFor = passages[passages.length - 1];
      }
      refresh(true);
      return true;
    }
    const control = targets.get(id);
    if (!control?.isConnected) return false;
    if (control instanceof win.HTMLOptionElement) {
      const select = control.closest("select");
      if (!select) return false;
      control.selected = true;
      select.dispatchEvent(new win.Event("input", { bubbles: true }));
      select.dispatchEvent(new win.Event("change", { bubbles: true }));
    } else if (typeof value === "string" && control.matches("input,textarea")) {
      (control as HTMLInputElement).value = value;
      control.dispatchEvent(new win.Event("input", { bubbles: true }));
      control.dispatchEvent(new win.Event("change", { bubbles: true }));
      answered.add(control);
    } else control.click();
    refresh(true);
    return true;
  };
}
