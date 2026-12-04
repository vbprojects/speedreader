import { useEffect, useMemo, useRef, useState } from "react";
import { AudioTransport } from "../audio/audio-transport";
import { bindBackgroundPlayback } from "../audio/background-playback";
import type { StoryPlayback } from "./StoryReader";
import type { Turn } from "../ingestion/sugarcube/runtime";

/** Narrate only the current rendered turn. Actions remain ordinary inline controls. */
export function NativePassageAudio({ turn, playback }: { turn: Turn; playback: StoryPlayback }) {
  const words = useMemo(() => turn.parts.map(part => typeof part === "string" ? part : ` ${part.label ?? ""} `)
    .join("").trim().split(/\s+/u).filter(Boolean).map((text, index) => ({ text, index, metadata: [] })), [turn]);
  const current = useRef(playback);
  current.current = playback;
  const transport = useRef<AudioTransport | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const clock = new AudioTransport({
      words: () => words, complete: () => true, allowedEnd: () => words.length,
      engine: () => current.current.audio.engine(), settings: () => current.current.audio.settings,
      canStart: () => true, canAdvance: () => true, onTick: () => {}, onBlocked: () => {}, onEnd: () => {},
      onStatus: (state, error) => {
        setPlaying(clock.running);
        current.current.onRunningChange(clock.running);
        current.current.audio.onStatus(state, error);
      },
      onObservedWpm: value => current.current.audio.onObservedWpm?.(value),
      onMeasurements: value => current.current.audio.onMeasurements?.(value),
    });
    transport.current = clock;
    const unbind = bindBackgroundPlayback(document, window, {
      hidden: () => document.visibilityState === "hidden",
      shouldContinue: () => clock.running && current.current.audio.settings.readAloudInBackground,
      pauseAndRelease: () => clock.releaseAudioDevice(), returned: () => {},
    });
    const close = current.current.onClose;
    return () => { unbind(); clock.destroy(); transport.current = null; close(); };
  }, [words, playback.audio.settings.readAloudVoice]);
  useEffect(() => { transport.current?.pause(); }, [playback.pauseRequest]);
  useEffect(() => { transport.current?.settingsChanged(); }, [playback.audio.settings.kokoroPacing, playback.audio.settings.speechCompression]);
  if (!words.length) return null;
  return <button onClick={() => playing ? transport.current?.pause() : transport.current?.resume()}>
    {playing ? "Pause speech" : "Read passage aloud"}
  </button>;
}
