import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { storyBlobs } from "../ingestion/sugarcube/source-blobs";
import { LegacyStorageError, PROTOCOL_VERSION, type Snapshot } from "../ingestion/sugarcube/storage-protocol";
import { createPublishedSession, type PublishedSession, type PublishedSessionStatus } from "./published-session";
import { PublishedStorageTools } from "./PublishedStorageTools";
import { SaveManager } from "./SaveManager";
import { parseCheckpoint, type Checkpoint } from "../db/story-slots";
import { acquireStoryAdvisory, type StoryAdvisoryStatus } from "./story-session";

import type { StorySessionProps } from "./StoryReader";
import { StoryActionMenu } from "./StoryActionMenu";
import { StoryWordStream } from "./StoryWordStream";
import { validPassage, type PassageSnapshot } from "../ingestion/sugarcube/story-actions";
import type { InteractionResponse } from "../interactions/types";

import { storyTheme } from "./story-theme";

const initialStatus: PublishedSessionStatus = { saving: false, error: "", retryable: false, blocked: false };

export function PublishedStory({
  bookId, library, onBack, settings, engine, actions = false, playback, settingsButton, speechStatus, onSettingsChange,
}: StorySessionProps & { actions?: boolean }) {
  const [reading, setReading] = useState(actions);
  // The embedded debugger receives the theme on launch. Reader preference
  // changes must not tear down the live story or its outstanding saves.
  const themeRef = useRef(settings.theme);
  themeRef.current = settings.theme;
  const [passage, setPassage] = useState<PassageSnapshot>();
  const [journalError, setJournalError] = useState("");
  const [sidebarError, setSidebarError] = useState("");
  const cursor = useRef({ turn: -1, index: 0 });
  const command = useRef<(snapshot: PassageSnapshot, response: InteractionResponse) => Promise<void>>(undefined);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const toggleDebug = useRef<(open: boolean) => void>(undefined);
  const wordstreamVisible = reading && !debugOpen && !passage?.publishedScreen;
  const importNative = useRef<(file: File) => Promise<void>>(undefined);
  const capture = useRef<() => Promise<Checkpoint>>(undefined);
  const restoreRuntime = useRef<string>(undefined);
  const mount = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState(initialStatus);
  const [leaving, setLeaving] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [sourceHash, setSourceHash] = useState<string>();
  const [advisory, setAdvisory] = useState<StoryAdvisoryStatus>();
  const [occupied, setOccupied] = useState(false);
  const [concurrentBook, setConcurrentBook] = useState<string>();
  const allowConcurrent = concurrentBook === bookId;
  const [generation, setGeneration] = useState(0);
  const [nativeSave, setNativeSave] = useState(engine === "SugarCube");
  const [canImport, setCanImport] = useState(false);
  const [connected, setConnected] = useState(false);
  const session = useRef<PublishedSession | undefined>(undefined);
  const back = useRef<() => void>(() => {});
  const onBackRef = useRef(onBack);
  useEffect(() => { onBackRef.current = onBack; }, [onBack]);
  useEffect(() => {
    let active = true;
    let frame: HTMLIFrameElement | undefined, port: MessagePort | undefined;
    let connect: ((event: MessageEvent) => void) | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let previousPassage: PassageSnapshot | undefined;
    let requestId = 0;
    let reply: ((ok: boolean, message?: string, checkpoint?: Checkpoint) => void) | undefined;
    setDebugOpen(false); setActionsOpen(false);
    setPassage(undefined); setSidebarError(""); setJournalError("");
    cursor.current = { turn: -1, index: 0 };
    let currentStatus = initialStatus;
    setStatus(initialStatus); setLeaving(false); setRecovery(false); setConnected(false); setOccupied(false); setSourceHash(undefined);
    function changed(next: PublishedSessionStatus) {
      currentStatus = next;
      if (next.error) clearTimeout(timeout);
      if (active) { setStatus(next); if (frame) frame.inert = next.blocked; }
    }
    let lock: ReturnType<typeof acquireStoryAdvisory> | undefined;
    back.current = () => {
      if (currentStatus.error) {
        if (window.confirm("Leave without waiting for the latest progress? Export this session first if you want to keep unsaved changes. A transaction already submitted may still finish.")) onBackRef.current();
      } else if (!session.current) onBackRef.current();
      else if (session.current.drain()) setLeaving(true);
    };
    function visibility() { if (document.visibilityState === "hidden") session.current?.flush(); }
    function pagehide() { session.current?.flush(); }
    document.addEventListener("visibilitychange", visibility); window.addEventListener("pagehide", pagehide);
    async function launch() {
      const source = await library.getTwineSource(bookId);
      if (!active) return;
      if (!source) throw new Error("Story source is missing.");
      setSourceHash(source.sourceHash);
      lock = acquireStoryAdvisory(bookId, state => { if (active) setAdvisory(state); });
      if (await lock.ready === "occupied" && !allowConcurrent) { if (active) setOccupied(true); return; }
      if (!active) return;
      let saved = await library.loadPublishedStorage(bookId, source.sourceHash);
      if (!active) return;
      frame = document.createElement("iframe"); frame.title = source.story.title;
      const url = import.meta.env.PROD && "__TAURI_INTERNALS__" in window
        ? convertFileSrc("host", "story-runtime") : import.meta.env.BASE_URL + "sugarcube-host.html";
      const host = new URL(url, document.baseURI);
      const origin = host.origin === "null" ? host.protocol + "//" + host.host : host.origin;
      frame.allow = "autoplay; fullscreen";
      frame.style.cssText = "width:100%;height:100%;border:0;background:white";
      function startTimeout() {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          session.current?.dispose(); session.current = undefined; port?.close();
          if (active) { setConnected(false); changed({ saving: false, error: "The published runtime did not start. Check this browser’s frame and script policies.", retryable: false, blocked: true }); }
        }, 15000);
      }
      connect = event => {
        if (!active || port || event.source !== frame?.contentWindow || event.origin !== origin || event.data !== "speedreader:story-host" || event.ports.length) return;
        const channel = new MessageChannel(), thisPort = channel.port1, epoch = crypto.randomUUID();
        port = thisPort;
        const writer = createPublishedSession({
          epoch, sourceHash: source.sourceHash, initial: saved,
          commit: batch => library.commitPublishedStorage(bookId, batch),
          send: message => thisPort.postMessage(message), close: () => thisPort.close(), changed,
          started: (capability, supportsImport) => {
            clearTimeout(timeout);
            if (active) { setNativeSave(capability ?? engine === "SugarCube"); setCanImport(!!supportsImport); setConnected(true); }
          },
          drained: () => { if (active) onBackRef.current(); },
          restarted: latest => {
            if (!active || thisPort !== port) return;
            reply?.(false); previousPassage = undefined; setPassage(undefined); cursor.current = { turn: -1, index: 0 };
            saved = latest; writer.dispose(); session.current = undefined; port = undefined;
            setDebugOpen(false); setConnected(false); if (frame) { frame.inert = false; startTimeout(); frame.src = url; }
          },
        });
        toggleDebug.current = open => {
          if (currentStatus.blocked || port !== thisPort) return;
          setDebugOpen(open);
          thisPort.postMessage({ epoch, type: "debug-panel", open });
        };
        function request(message: Record<string, unknown>, timeoutMs = 3000, captured?: (value: Checkpoint) => void) {
          return new Promise<void>((resolve, reject) => {
            if (reply || currentStatus.blocked || port !== thisPort) { reject(new Error("Story is busy.")); return; }
            const timer = setTimeout(() => reply?.(false), timeoutMs);
            reply = (ok, message, checkpoint) => {
              clearTimeout(timer); reply = undefined;
              if (ok && captured) {
                try { captured(parseCheckpoint(checkpoint!)); } catch (error) { reject(error); return; }
              }
              if (ok) resolve(); else reject(new Error(message || "The story changed or did not answer. Try the current action or open Twine."));
            };
            thisPort.postMessage({ ...message, epoch, requestId: ++requestId });
          });
        }
        importNative.current = file => request({ type: "import-native-save", file }, 30000);
        capture.current = () => new Promise((resolve, reject) => {
          request({ type: "capture-slot" }, 10000, resolve).catch(reject);
        });
        command.current = (snapshot, response) => request({ type: "story-action", revision: snapshot.revision,
            id: response.kind === "single-choice" ? response.optionId : response.interactionId,
            value: response.kind === "text-input" ? response.value : undefined });
        session.current = writer;
        thisPort.onmessage = event => {
          if (!active || thisPort !== port) return;
          if (event.ports.length) { writer.dispose(); changed({ saving: false, retryable: false, blocked: true, error: "Unexpected port in story message." }); return; }
          const data = event.data;
          if (data?.epoch === epoch && data.type === "debug-closed") {
            setDebugOpen(false);
            if (typeof data.error === "string") setSidebarError(data.error.slice(0, 512));
            return;
          }
          if (data?.epoch === epoch && data.type === "save-import-available") {
            if (typeof data.available === "boolean") setCanImport(data.available);
            return;
          }
          if (data?.epoch === epoch && data.type === "journal-error") {
            setJournalError(String(data.message).slice(0, 512)); return;
          }
          if (data?.epoch === epoch && data.type === "passage") {
            const next = data.snapshot;
            if (!validPassage(next)) return;
            if (next.turn === previousPassage?.turn && previousPassage.text !== next.text) {
              const before = previousPassage.text.trim().split(/\s+/);
              const after = next.text.trim().split(/\s+/);
              let prefix = 0;
              while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
              // An explicit reveal starts at its new words. A timed update
              // keeps the cursor unless the story rewrote already-read text.
              if (next.sidebar !== "open") cursor.current = { turn: next.turn, index: reply ? prefix : Math.min(cursor.current.index, prefix) };
            }
            if (next.turn !== previousPassage?.turn || !next.controls.length) setActionsOpen(false);
            previousPassage = next;
            setSidebarError("");
            setPassage(next);
            return;
          }
          if (data?.epoch === epoch && data.type === "action-result") {
            if (data.requestId === requestId) reply?.(data.accepted === true, typeof data.error === "string" ? data.error.slice(0, 256) : undefined, data.checkpoint);
            return;
          }
          writer.receive(data);
        };
        thisPort.onmessageerror = () => { writer.dispose(); changed({ saving: false, retryable: false, blocked: true, error: "Story message could not be decoded." }); };
        const { html, assets } = storyBlobs(source);
        frame?.contentWindow?.postMessage({ v: PROTOCOL_VERSION, epoch, engine, runtime: restoreRuntime.current, theme: themeRef.current, actions: true, html, assets: assets ?? [], entryPath: source.entryPath, ...saved.snapshot }, origin, [channel.port2]);
        restoreRuntime.current = undefined;
      };
      window.addEventListener("message", connect);
      frame.src = url; mount.current?.appendChild(frame); startTimeout();
    }
    void launch().catch(cause => {
      if (active) {
        setRecovery(cause instanceof LegacyStorageError);
        changed({ saving: false, error: cause instanceof Error ? cause.message : "Could not open this story.", retryable: false, blocked: true });
      }
    });
    return () => {
      active = false; reply?.(false); command.current = undefined; importNative.current = undefined; clearTimeout(timeout);
      document.removeEventListener("visibilitychange", visibility); window.removeEventListener("pagehide", pagehide);
      if (connect) window.removeEventListener("message", connect);
      session.current?.dispose(); session.current = undefined; port?.close(); frame?.remove(); lock?.stop();
    };
  }, [library, bookId, generation, allowConcurrent, actions, engine]);

  async function replaceStored(snapshot: Snapshot, expected?: string | null) {
    if (!sourceHash) throw new Error("Story source is missing.");
    const writer = session.current;
    await writer?.suspend();
    try {
      if (expected === undefined && !writer) throw new Error("Story session closed.");
      await library.replacePublishedStorage(bookId, { sourceHash, expected: expected === undefined ? writer!.revision() : expected, revision: crypto.randomUUID(), snapshot });
      // Stop the old producer before the next effect starts. A queued old-port
      // message can never overwrite the explicitly imported replacement.
      writer?.dispose(); if (session.current === writer) session.current = undefined;
    } catch (cause) { writer?.resume(); throw cause; }
  }
  async function submit(response: InteractionResponse) {
    if (!passage || !command.current) throw new Error("Story session has closed.");
    const id = response.kind === "single-choice" ? response.optionId : response.interactionId;
    if (passage.controls.find(control => control.id === id)?.openTwine) {
      setActionsOpen(false); setReading(false); return;
    }
    await command.current(passage, response);
  }
  return <main className="story-screen story-session" style={storyTheme(settings.theme)}>
    <header className="story-toolbar story-tools story-glass"><button onClick={() => back.current()}>Library</button>{" "}
      {settingsButton}
      {wordstreamVisible && speechStatus}
      {connected && <SaveManager key={generation} bookId={bookId} library={library} disabled={status.blocked || leaving}
        turn={passage?.sidebar === "open" || passage?.publishedScreen ? undefined : passage?.name || passage?.turn}
        capture={() => capture.current!()} load={async slot => {
          await replaceStored(slot.snapshot);
          restoreRuntime.current = slot.runtime;
          setGeneration(value => value + 1);
        }} />}
      {connected && <button aria-pressed={debugOpen} disabled={status.blocked || leaving} onClick={() => toggleDebug.current?.(!debugOpen)}>Story debugger</button>}{" "}
      {connected && !debugOpen && !passage?.publishedScreen && <button onClick={() => setReading(value => !value)}>{reading ? "Open Twine" : "Read as wordstream"}</button>}{" "}
      {connected && wordstreamVisible && Boolean(passage?.controls.length) && <button aria-haspopup="dialog"
        disabled={status.blocked || leaving} onClick={() => setActionsOpen(true)}>Actions</button>}
      {connected && wordstreamVisible && passage?.sidebar && <button type="button" disabled={status.blocked || leaving}
        aria-pressed={passage.sidebar === "open"} onClick={async () => {
          try {
            await command.current?.(passage, { schemaVersion: 1, kind: "continue", interactionId: "view-sidebar" });
          } catch (error) { setSidebarError(String(error)); }
        }}>{passage.sidebar === "open" ? "Return to passage" : "View sidebar"}</button>}
      {sidebarError && <span role="alert">{sidebarError}</span>}
      {(status.saving || leaving) && <span role="status">{leaving ? "Finishing saves…" : "Saving…"}</span>}</header>
    {journalError && <p role="alert">Story action save problem: {journalError}</p>}
    {occupied && <section role="alert" className="story-tools">
      <p>This story is open in another tab. Close it there, then reopen here to use the latest save.</p>
      <button onClick={() => setGeneration(value => value + 1)}>Check again</button>{" "}
      <button onClick={() => setConcurrentBook(bookId)}>Continue in this tab</button>
      <p>Continuing keeps both sessions separate. A conflicting save pauses this session and offers export; it does not replace the other tab’s progress.</p>
    </section>}
    {!occupied && advisory?.state === "occupied" && <p role="status">Another tab may be reading this story. If saves conflict, export this session before reopening.</p>}
    {status.error && <p role="alert">{status.error}{" "}
      {status.retryable && <button onClick={() => session.current?.retry()}>Retry save</button>}{" "}
      <button onClick={() => {
        if (window.confirm("Reopen the last saved state? Export this session first to keep any unsaved changes.")) setGeneration(value => value + 1);
      }}>Reopen saved story</button>
    </p>}
    {recovery && <p>Open Save storage and recovery to export the original, select entries that fit, or import a compatible backup. The original save is retained until you confirm replacement.</p>}
    {sourceHash && <PublishedStorageTools key={`${bookId}:${sourceHash}:${generation}`} sourceHash={sourceHash} nativeSave={nativeSave}
      importNative={connected && canImport && !status.blocked && !leaving ? file =>
        importNative.current?.(file) ?? Promise.reject(new Error("Story session has closed.")) : undefined}
      getStored={() => library.inspectPublishedRecovery(bookId, sourceHash)}
      getLive={connected ? () => session.current?.exportLive() ?? Promise.reject(new Error("The session has closed.")) : undefined}
      getBudget={() => library.getPublishedStorageUsage()} replaceStored={replaceStored}
      onImported={() => setGeneration(value => value + 1)} />}
    <div className="story-stage">
      <div className="story-frame" ref={mount} aria-hidden={wordstreamVisible || undefined} inert={wordstreamVisible} />
      {wordstreamVisible && <div className="story-content">
        {connected && !status.blocked && !leaving && (actionsOpen && passage
          ? <StoryActionMenu passage={passage} theme={settings.theme} submit={submit} close={() => setActionsOpen(false)} />
          : passage ? <StoryWordStream key={passage.turn + ":" + passage.revision} passage={passage} settings={settings}
              playback={playback} viewMode={settings.viewMode} setViewMode={viewMode => onSettingsChange({ viewMode })}
              initialIndex={cursor.current.turn === passage.turn ? cursor.current.index : 0}
              position={index => { if (passage.sidebar !== "open") cursor.current = { turn: passage.turn, index }; }}
              submit={submit} />
            : <p>Waiting for a passage. You can also open Twine.</p>)}
      </div>}
    </div>
  </main>;
}
