// Standalone classic script in the opaque-origin story document.
import * as actionJournal from "./action-journal";
import * as storageProtocol from "./storage-protocol";
import * as storyDebugger from "./debug-panel";
import * as storyActions from "./story-actions";
import * as storageFrame from "./storage-frame";
import storyToolsCss from "../../reader/story-tools.css?inline";
import { storyTheme } from "../../reader/story-theme";
import type { Theme } from "../../settings/types";
import type { TwineEngine } from "../twine-formats";

(() => {
  if (window === parent) return;
  const host = new URL(document.baseURI);
  const native = host.protocol === "story-runtime:" || host.hostname === "story-runtime.localhost";
  const hostOrigin = host.origin === "null" ? host.protocol + "//" + host.host : host.origin;
  const appOrigins = native ? ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] : [hostOrigin];
  if (location.href !== "about:srcdoc") {
    // The trusted outer document can be served from the app's offline cache.
    // Only its opaque-origin child ever receives or executes the imported HTML.
    const child = document.createElement("iframe");
    child.title = "Published story";
    child.setAttribute("sandbox", "allow-scripts allow-downloads allow-forms allow-modals allow-presentation allow-popups");
    child.allow = "autoplay; fullscreen";
    child.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    const script = document.currentScript?.textContent;
    if (!script) return;
    window.addEventListener("message", event => {
      if (event.source === child.contentWindow && event.origin === "null" && event.data === "speedreader:story-host") {
        parent.postMessage("speedreader:story-host", native ? "*" : hostOrigin);
      } else if (event.source === parent && appOrigins.includes(event.origin) && event.ports.length === 1) {
        child.contentWindow?.postMessage(event.data, "*", [event.ports[0]]);
      }
    });
    child.srcdoc = "<!doctype html><title>Story</title><body><script>" + script + "<" + "/script>";
    document.body.replaceChildren(child);
    return;
  }
  if (self.origin !== "null") return;
  type Entries = [string, string][];
  interface Launch {
    v: 2;
    epoch: string;
    html: string | Blob;
    local: Entries;
    session: Entries;
    assets: { path: string; mimeType: string; data: ArrayBuffer | Blob }[];
    entryPath?: string;
    actions?: boolean;
    engine?: TwineEngine;
    theme?: Theme;
    runtime?: string;
  }

  async function boot(event: MessageEvent<Launch>) {
    if (event.source !== parent || event.origin !== hostOrigin || event.ports.length !== 1) return;
    if (!event.data || event.data.v !== storageProtocol.PROTOCOL_VERSION || !storageProtocol.validToken(event.data.epoch)
      || (typeof event.data.html !== "string" && !(event.data.html instanceof Blob)) || !Array.isArray(event.data.assets)) { event.ports[0].close(); return; }
    window.removeEventListener("message", boot);
    const port = event.ports[0];
    const launch = event.data;
    const engine = launch.engine ?? "SugarCube";
    try {
      const bridge = storageFrame.createStorageBridge(storageProtocol, port, storageProtocol.parseSnapshot(launch), launch.epoch, undefined, actionJournal.PREFIX);
      Object.defineProperty(window, "localStorage", { value: bridge.local });
      Object.defineProperty(window, "sessionStorage", { value: bridge.session });
      const sourceHtml = typeof launch.html === "string" ? launch.html : await launch.html.text();
      // Open before installing story listeners: document.open removes listeners
      // from the old document and window. The private message port survives.
      document.open();
      // document.open removes old document/window event listeners. Reattach here.
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") bridge.flush(); });
      window.addEventListener("pagehide", () => bridge.flush());
      const packageRoot = "https://story.invalid/";
      const entry = new URL(launch.entryPath || "story.html", packageRoot);
      const assets = new Map<string, string>();
      for (const asset of launch.assets) {
        const url = new URL(asset.path, packageRoot);
        assets.set(url.href, URL.createObjectURL(asset.data instanceof Blob ? asset.data : new Blob([asset.data], { type: asset.mimeType })));
      }
      function resource(path: string, base = entry.href) {
        try {
          const url = new URL(path, base);
          // Libraries may already have absolutized a relative path against the frame.
          const hostDirectory = new URL(".", host.href).href;
          const key = url.href.startsWith(hostDirectory) ? new URL(url.href.slice(hostDirectory.length), base) : url;
          const fragment = key.hash;
          key.search = "";
          key.hash = "";
          const blob = assets.get(key.href);
          return blob ? blob + fragment : path;
        } catch { return path; }
      }
      function css(text: string, base: string) {
        return text.replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (_, quote: string, path: string) =>
          "url(" + quote + resource(path, base) + quote + ")");
      }
      // Resolve files referenced by a packaged stylesheet against that stylesheet.
      for (const asset of launch.assets.filter(asset => asset.mimeType === "text/css")) {
        const url = new URL(asset.path, packageRoot).href;
        const text = css(asset.data instanceof Blob ? await asset.data.text() : new TextDecoder().decode(asset.data), url);
        assets.set(url, URL.createObjectURL(new Blob([text], { type: "text/css" })));
      }
      function resolveElement(element: Element) {
        for (const name of ["src", "href", "poster", "data", "style"]) {
          const original = element.getAttribute(name);
          if (!original) continue;
          const resolved = name === "style" ? css(original, entry.href) : resource(original);
          if (resolved !== original) element.setAttribute(name, resolved);
        }
      }
      let html = sourceHtml;
      if (assets.size) {
        const doc = new DOMParser().parseFromString(html, "text/html");
        doc.querySelectorAll("[src],[href],[poster],[data],[style]").forEach(resolveElement);
        for (const style of doc.querySelectorAll("style")) style.textContent = css(style.textContent ?? "", entry.href);
        html = "<!doctype html>" + doc.documentElement.outerHTML;
        const observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === "attributes" && record.target instanceof Element) resolveElement(record.target);
            for (const node of record.addedNodes) if (node instanceof Element) {
              resolveElement(node);
              node.querySelectorAll("[src],[href],[poster],[data],[style]").forEach(resolveElement);
            }
          }
        });
        observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "href", "poster", "data", "style"] });
        // Detached script and media elements may start loading before an observer runs.
        for (const [prototype, property] of [
          [HTMLScriptElement.prototype, "src"], [HTMLLinkElement.prototype, "href"],
          [HTMLImageElement.prototype, "src"], [HTMLMediaElement.prototype, "src"],
          [HTMLVideoElement.prototype, "poster"], [HTMLSourceElement.prototype, "src"],
          [HTMLTrackElement.prototype, "src"],
        ] as const) {
          const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
          if (!descriptor?.set || !descriptor.configurable) continue;
          Object.defineProperty(prototype, property, { ...descriptor,
            set(this: Element, path: string) { descriptor.set!.call(this, resource(String(path))); },
          });
        }
        const originalFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          if (input instanceof Request) {
            const resolved = resource(input.url);
            return originalFetch(resolved === input.url ? input : new Request(resolved, input), init);
          }
          return originalFetch(resource(String(input)), init);
        };
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function(method: string, url: string | URL, ...options: [boolean?, string?, string?]) {
          Reflect.apply(open, this, [method, resource(String(url)), ...options]);
        };
      }
      document.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target.closest("[data-passage]") : null;
        if (!target?.localName.includes("-") || event.defaultPrevented || customElements.get(target.localName)) return;
        const engine = (window as Window & { SugarCube?: { Engine: { play(passage: string): void } } }).SugarCube?.Engine;
        const passage = target.getAttribute("data-passage");
        if (engine && passage) { event.preventDefault(); engine.play(passage); }
      });
      // Harlowe exposes Engine and State to story scripts inside its closure.
      let harlowe: { capture(): string; restore(value: string): void; enter: (name: string) => void; current: () => string; render?(name: string, original?: string, replacement?: string): void | (() => void); variable?(name: string): unknown } | undefined;
      if (engine === "Harlowe" && launch.actions) {
        document.addEventListener("speedreader:harlowe-ready", event => {
          harlowe = (event as CustomEvent<typeof harlowe>).detail;
        }, { once: true });
        html += '<script role="script" type="text/twine-javascript">' +
          'if (typeof Engine !== "undefined" && typeof Engine.goToPassage === "function" && typeof State !== "undefined") {' +
          'document.dispatchEvent(new CustomEvent("speedreader:harlowe-ready", { detail: {' +
          'enter: function(name) { Engine.goToPassage(name); }, current: function() { return State.passage; },' +
          'capture: function() { var data = State.serialise(false); return data.pastAndPresent || data; },' +
          'restore: function(data) { State.deserialise(data); Engine.showPassage(State.passage, false); },' +
          'variable: function(name) { return name[0] === "$" ? State.variables[name.slice(1)] : undefined; },' +
          'render: typeof Passages !== "undefined" && typeof Passages.get === "function" && typeof Engine.showPassage === "function" ? function(name, original, replacement) {' +
          'if (name !== State.passage) throw Error("The active passage changed.");' +
          'if (replacement === undefined) { Engine.showPassage(name); return; }' +
          'var p = Passages.get(name); if (!p || typeof p.set !== "function" || p.get("source") !== original) throw Error("Passage source has changed.");' +
          'function clear() { if (Passages.clearTreeCache) Passages.clearTreeCache(); }' +
          'function restore() { if (p.get("source") === replacement) { p.set("source", original); clear(); } }' +
          'try { p.set("source", replacement); clear(); Engine.showPassage(name); return restore; } catch(e) { restore(); throw e; }' +
          '} : undefined' +
          '} })); }<' + '/script>';
      }
      if (launch.runtime && (engine === "Sugarcane" || engine === "Jonah" || engine === "Snowman")) {
        location.hash = launch.runtime;
      }
      document.write(html);
      document.close();
      // A packaged script in <head> can pause the HTML parser before <body>
      // exists. Install the DOM bridge only after the written document is ready.
      if (document.readyState === "loading") {
        await new Promise<void>(resolve => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }));
      }
      const game = () => engine === "SugarCube" ? (window as Window & { SugarCube?: actionJournal.Runtime }).SugarCube : undefined;
      let current: storyActions.PassageSnapshot | undefined;
      const globals = window as Window & {
        passage?: { name?: string };
        engine?: { state?: { get(key: string): unknown; saveToStorage?(): void } };
        go?: (name: string) => void;
        story?: { show(name: string): void; saveHash?(): string };
        state?: { save?(): string; display(name: string): void; history?: { passage?: { title?: string } }[] };
      };
      function enterPassage() {
        switch (engine) {
          case "Harlowe": return harlowe?.enter;
          case "Chapbook": return globals.go;
          case "Snowman": return globals.story?.show?.bind(globals.story);
          case "Sugarcane": case "Jonah": return globals.state?.display?.bind(globals.state);
        }
      }
      function runtimePassage() {
        switch (engine) {
          case "SugarCube": return game()?.State?.passage;
          case "Harlowe": return harlowe?.current();
          case "Snowman": return globals.passage?.name;
          case "Chapbook": {
            const name = globals.engine?.state?.get("passage.name");
            return typeof name === "string" ? name : undefined;
          }
          case "Jonah": case "Sugarcane": return globals.state?.history?.[0]?.passage?.title;
        }
      }
      const passage = () => runtimePassage() || current?.name || (current ? `Passage ${current.turn}` : "");
      type Action = import("./action-journal").Action;
      let pending: Action | undefined;
      let readerAction = false;
      let debug: ReturnType<typeof storyDebugger.createDebugPanel> | undefined;
      let lastPassage = "";
      function report(problem: unknown) {
        port.postMessage({ epoch: launch.epoch, type: "journal-error", message: String(problem).slice(0, 512) });
      }
      function finishAction() {
        if (!pending) return;
        const action = pending;
        pending = undefined;
        action.after = passage();
        lastPassage = action.after;
        let checkpoint: string | undefined;
        try { checkpoint = actionJournal.nativeCheckpoint(game()); }
        catch (error) { report(error); }
        try { actionJournal.appendAction(bridge.journal, action, checkpoint); }
        catch (error) {
          // If the native checkpoint alone exceeds the budget, retain the
          // action and invalidate the stale checkpoint in one smaller commit.
          if (checkpoint && error instanceof DOMException && error.name === "QuotaExceededError") {
            try { actionJournal.appendAction(bridge.journal, action); }
            catch (logError) { report(logError); return; }
          }
          report(error);
        }
      }
      function begin(source: Action["source"], kind: string, label: string, value?: string, control?: string) {
        finishAction();
        pending = { source, kind, label, control, value, time: Date.now(), before: passage(), after: "" };
      }
      // Trusted events cover direct play in Twine. Reader commands record
      // their own semantic response and may dispatch multiple DOM events.
      function direct(event: Event) {
        if ((debug && event.composedPath().includes(debug.host)) || readerAction || !event.isTrusted || !passage()) return;
        const el = event.composedPath().find(node => node instanceof HTMLElement) as HTMLElement | undefined;
        if (!el) return;
        const target = el.closest<HTMLElement>("button,a,input,textarea,select,[role=button],[role=link],[data-passage]") ?? el;
        const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
        const value = event.type === "change" && field && !target.matches("[type=password],[type=file]") ? target.value : undefined;
        begin("twine", event instanceof KeyboardEvent ? "key:" + event.key : event.type, (target.getAttribute("aria-label") || target.title || target.textContent || target.id || target.tagName).trim().slice(0, 1024), value, target.id || target.dataset.passage);
        const started = pending;
        window.setTimeout(() => { if (pending === started) finishAction(); }, 0);
      }
      // Record keyboard-operated custom controls without collecting typed characters.
      document.addEventListener("keydown", event => {
        if (event.isTrusted && !event.repeat && !event.isComposing && ["Enter", " ", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
          && !(event.target instanceof Element && event.target.closest("input,textarea,[contenteditable]"))) direct(event);
      }, true);
      for (const type of ["click", "change", "submit"]) document.addEventListener(type, direct, true);
      // Flush a direct click before the parent takes a recovery snapshot or drains.
      port.addEventListener("message", ({ data }) => {
        if (data?.epoch === launch.epoch && ["export", "drain", "flush"].includes(data.type)) finishAction();
      }, { capture: true });
      function trackPassage() {
        const next = passage();
        if (!next || readerAction || pending || next === lastPassage) return;
        if (lastPassage) {
          // Timed macros and custom scripts may navigate after the input handler returns.
          begin("twine", "navigation", next);
          pending!.before = lastPassage;
          finishAction();
        } else {
          lastPassage = next;
          try {
            const checkpoint = actionJournal.nativeCheckpoint(game());
            bridge.journal.commit(checkpoint ? [] : ["native"], checkpoint ? [["native", checkpoint]] : []);
          } catch (error) { report(error); }
        }
      }
      function readPassages() {
        const doc = new DOMParser().parseFromString(sourceHtml, "text/html");
        return Array.from(doc.querySelectorAll("tw-storydata > tw-passagedata, #storeArea > [tiddler], #store-area > [tiddler]"),
          el => ({ name: el.getAttribute("name") ?? el.getAttribute("tiddler") ?? "", text: el.textContent ?? "" }));
      }
      let started = false;
      function chapbookSaveSystem() {
        if (engine !== "Chapbook") return;
        const system = (window as Window & { SaveSystem?: { saveHandler(value: string): unknown } }).SaveSystem;
        if (typeof system?.saveHandler === "function") return system;
      }
      let importAvailable = false;
      function announceStart() {
        const save = game()?.Save;
        const available = !!(save?.disk?.load || save?.deserialize || chapbookSaveSystem());
        if (started) {
          // Chapbook can install author extensions after document load.
          if (available !== importAvailable) port.postMessage({ epoch: launch.epoch, type: "save-import-available", available });
          importAvailable = available;
          return;
        }
        started = true;
        importAvailable = available;
        port.postMessage(storageProtocol.envelope(launch.epoch, { type: "started", nativeSave: !!(save?.base64?.save || save?.serialize),
          nativeImport: available }));
      }
      if (launch.actions === true) {
        const act = storyActions.installStoryActions(document, snapshot => {
          if (engine === "Harlowe" && launch.runtime && harlowe && snapshot.text) {
            const value = launch.runtime;
            launch.runtime = undefined;
            try { harlowe.restore(value); }
            catch (error) {
              port.postMessage(storageProtocol.envelope(launch.epoch, { type: "error", message: String(error).slice(0, 512) }));
            }
            return;
          }
          current = snapshot;
          if (engine !== "SugarCube" && (snapshot.controls.length || snapshot.text)) announceStart();
          if (!game()?.State && snapshot.sidebar !== "open") trackPassage();
          debug?.refresh();
          port.postMessage({ epoch: launch.epoch, type: "passage", snapshot });
        }, engine);
        port.addEventListener("message", async ({ data }) => {
          if (data?.epoch !== launch.epoch) return;
          if (data.type === "capture-slot") {
            try {
              finishAction();
              let runtime: string | undefined;
              switch (engine) {
                case "SugarCube": {
                  const legacy = game()?.state;
                  const index = legacy?.active.sidx;
                  runtime = legacy ? JSON.stringify(legacy.marshal(index === undefined ? undefined : index + 1))
                    : game()?.Save?.base64?.save({ speedreaderVariables: game()?.State?.variables }) ?? actionJournal.nativeCheckpoint(game());
                  break;
                }
                case "Harlowe": runtime = harlowe?.capture(); break;
                case "Snowman": runtime = globals.story?.saveHash?.(); break;
                case "Chapbook": globals.engine?.state?.saveToStorage?.(); break;
                case "Sugarcane": case "Jonah": runtime = globals.state?.save?.(); break;
              }
              const snapshot = bridge.snapshot();
              if (engine === "Harlowe" && runtime && typeof runtime === "string") {
                const session = snapshot.session.find(entry => entry[0] === "Saved Session");
                if (session) { session[1] = runtime; runtime = undefined; }
              }
              if (!runtime && !snapshot.session.length && !snapshot.local.some(([key]) => !key.startsWith(actionJournal.PREFIX))) {
                throw new Error("This story has no restorable state yet.");
              }
              port.postMessage({ epoch: launch.epoch, type: "action-result", requestId: data.requestId, accepted: true,
                checkpoint: { passage: passage(), runtime, snapshot } });
            } catch (error) {
              port.postMessage({ epoch: launch.epoch, type: "action-result", requestId: data.requestId, accepted: false, error: String(error) });
            }
            return;
          }
          if (data.type === "import-native-save") {
            try {
              const before = passage();
              const runtime = game();
              const save = runtime?.Save;
              const chapbook = chapbookSaveSystem();
              if (!(data.file instanceof Blob) || !data.file.size || data.file.size > storageProtocol.LIMIT.area)
                throw new Error("Select a nonempty Twine save up to " + storageProtocol.LIMIT.area / 1024 ** 2 + " MiB.");
              if (chapbook) {
                await chapbook.saveHandler(await data.file.text());
              } else if (save?.disk?.load && runtime?.Engine) {
                await save.disk.load({ target: { files: [data.file] } });
                runtime.Engine.show();
              } else if (!save?.deserialize || save.deserialize((await data.file.text()).trim()) === null) {
                throw new Error("This story could not load that save.");
              }
              if (runtime?.Dialog?.isOpen()) runtime.Dialog.close();
              begin("reader", "import-save", "Imported Twine save");
              pending!.before = before;
              finishAction();
              bridge.flush();
              port.postMessage({ epoch: launch.epoch, type: "action-result", requestId: data.requestId, accepted: true });
            } catch (error) {
              port.postMessage({ epoch: launch.epoch, type: "action-result", requestId: data.requestId, accepted: false, error: String(error).slice(0, 256) });
            }
            return;
          }
          if (data.type === "debug-panel") {
            try {
              if (!data.open) { debug?.close(); return; }
              const runtime = (window as Window & { SugarCube?: storyDebugger.DebugRuntime }).SugarCube;
              const inspectable = engine === "SugarCube" && runtime?.State?.passage && runtime.Engine ? runtime : undefined;
              debug ??= storyDebugger.createDebugPanel(document, inspectable, () => current, act, (kind, label, mutate, value) => {
                begin("twine", kind, label, value);
                readerAction = true;
                try { mutate(); finishAction(); }
                finally { readerAction = false; pending = undefined; }
              }, () => port.postMessage({ epoch: launch.epoch, type: "debug-closed" }),
              { css: storyToolsCss, palette: storyTheme(launch.theme ?? "light"), passages: readPassages,
                engine, render: harlowe?.render, variable: harlowe?.variable, liveTargets: () => storyActions.renderedDestinations(document, engine), currentName: runtimePassage, enter: enterPassage() });
              debug.open();
            } catch (error) { port.postMessage({ epoch: launch.epoch, type: "debug-closed", error: String(error).slice(0, 512) }); }
            return;
          }
          if (data.type !== "story-action") return;
          const control = current?.controls.find(c => c.id === data.id);
          begin("reader", data.value !== undefined ? "text-input" : data.id === "view-sidebar" ? "sidebar" : "activate",
            control?.label ?? data.id, data.value, data.id);
          readerAction = true;
          let accepted = false;
          let error: string | undefined;
          try { accepted = act(data.revision, data.id, data.value); }
          catch (cause) { error = String(cause).slice(0, 256); }
          finally {
            readerAction = false;
            if (accepted) finishAction(); else pending = undefined;
          }
          port.postMessage({ epoch: launch.epoch, type: "action-result", requestId: data.requestId, accepted, error });
        });
      }
      if (engine !== "SugarCube") {
        // These engines may bootstrap on load (Twine 1) or in a deferred
        // module (Chapbook). Authors can also supply a custom passage layout.
        if (document.readyState === "complete") announceStart();
        else window.addEventListener("load", announceStart, { once: true });
        return;
      }
      const startup = window.setInterval(async () => {
        const api = game()?.Engine;
        if (launch.runtime && !game()?.state && (!api || (api.States && api.state === api.States.Init))) return;
        if (game()) {
          clearInterval(startup);
          if (launch.runtime) {
            try {
              const save = game()?.Save;
              const legacy = game()?.state;
              if (legacy) {
                legacy.unmarshal(JSON.parse(launch.runtime));
                legacy.display(legacy.setActiveState(legacy.top).title, null, "replace");
              } else if (save?.base64?.load) {
                const metadata = await save.base64.load(launch.runtime) as { speedreaderVariables?: Record<string, unknown> } | undefined;
                game()?.Engine?.show();
                const variables = game()?.State?.variables;
                const saved = metadata?.speedreaderVariables;
                if (variables && saved && typeof saved === "object") {
                  for (const key of Object.keys(variables)) if (!Object.prototype.hasOwnProperty.call(saved, key)) delete variables[key];
                  for (const [key, value] of Object.entries(saved)) {
                    Object.defineProperty(variables, key, { value, configurable: true, enumerable: true, writable: true });
                  }
                }
              } else if (!save?.deserialize || save.deserialize(launch.runtime) === null) {
                throw new Error("The story rejected this checkpoint.");
              }
            } catch (error) {
              port.postMessage(storageProtocol.envelope(launch.epoch, { type: "error", message: String(error).slice(0, 512) }));
              return;
            }
          }
          // Reloading a written srcdoc is browser-dependent. Restart the trusted
          // host after SugarCube resets its session, retaining its named slots.
          const runtime = window as Window & { jQuery?: (doc: Document) => { on(name: string, fn: () => void): void } };
          runtime.jQuery?.(document).on(":passageend", trackPassage);
          trackPassage();
          runtime.jQuery?.(document).on(":enginerestart", () => {
            finishAction();
            bridge.restart();
          });
          announceStart();
        }
      }, 50);
    } catch (error) {
      port.postMessage(storageProtocol.envelope(launch.epoch, { type: "error", message: String(error).slice(0, storageProtocol.LIMIT.error) }));
    }
  }
  window.addEventListener("message", boot);
  parent.postMessage("speedreader:story-host", hostOrigin);
})();
