import type { StoryPlayback } from "./StoryReader";
import { useEffect, useMemo, useRef, useState } from "react";
import { SpeedReader } from "../display";
import { InlineInteraction, type InteractionResponse, type ReaderInteraction } from "../interactions";
import { textToStream } from "../ingestion/text";
import type { PassageSnapshot } from "../ingestion/sugarcube/story-actions";
import { createPacingEngine } from "../pacing/from-settings";
import type { GlobalSettings } from "../settings/types";

export function passageFlow(passage: PassageSnapshot) {
  const stream = passage.text.trim() ? textToStream(passage.text, "Current passage") : undefined;
  const base = { schemaVersion: 1 as const, boundary: stream?.words.length ?? 0 };
  const actions: ReaderInteraction[] = passage.controls.filter(c => c.value !== undefined && !c.answered)
    .map(c => ({ ...base, kind: "text-input", id: c.id, label: c.label, defaultValue: c.value, field: c.field }));
  const choices = passage.controls.filter(c => c.value === undefined && !c.menuOnly);
  if (choices.length === 1) actions.push({ ...base, kind: "continue", ...choices[0] });
  if (choices.length > 1) actions.push({ ...base, kind: "single-choice", id: "choices", options: choices });
  if (stream) stream.interactions = actions;
  return { stream, actions };
}

export function StoryWordStream({ passage, settings, submit, initialIndex, position, viewMode, setViewMode, playback }: {
  playback: StoryPlayback; passage: PassageSnapshot; settings: GlobalSettings; submit: (response: InteractionResponse) => Promise<void>;
  initialIndex: number; position: (index: number) => void;
  viewMode: GlobalSettings["viewMode"]; setViewMode: (view: GlobalSettings["viewMode"]) => void;
}) {
  useEffect(() => playback.onClose, [playback.onClose]);
  const pacing = useMemo(() => createPacingEngine(settings), [settings]);
  const { stream, actions } = useMemo(() => passageFlow(passage), [passage]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  if (stream) return <SpeedReader audio={playback.audio} pauseRequest={playback.pauseRequest} onRunningChange={playback.onRunningChange} stream={stream} pacing={pacing} config={{ wpm: settings.wpm }}
    theme={settings.theme} fontSize={settings.fontSize} fontFamily={settings.fontFamily} showNav={false}
    initialViewMode={viewMode} onViewModeChange={setViewMode} initialIndex={Math.min(initialIndex, stream.words.length - 1)}
    onPositionChange={position} onInteractionSubmit={submit} />;
  return actions.length ? <InlineInteraction centered={viewMode === "read-along"} interaction={actions[0]} theme={settings.theme} busy={busy} error={error}
    onSubmit={async response => {
      if (pending.current) return;
      pending.current = true; setBusy(true);
      try { await submit(response); }
      catch (cause) { setError(String(cause)); }
      finally { pending.current = false; setBusy(false); }
    }} /> : <p>{passage.controls.length ? "Open Actions to see the available controls." : "This passage has no readable text or actions. Open Twine to interact with it."}</p>;
}
