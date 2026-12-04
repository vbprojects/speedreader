import { useCallback, useEffect, useState } from "react";
import { AudioPanel } from "./AudioPanel";
import { useAudioEngine } from "./use-audio-engine";
import type { AudioMeasurements, AudioState } from "./audio-transport";
import type { GlobalSettings, ReaderSettings } from "../settings/types";

export function useReaderSpeech(title: string, settings: GlobalSettings, onChange: (patch: ReaderSettings) => void, running: boolean) {
  const engine = useAudioEngine(settings.readAloudVoice);
  const [pauseRequest, setPauseRequest] = useState(0);
  const pause = useCallback(() => setPauseRequest(n => n + 1), []);
  const [observedWpm, onObservedWpm] = useState<number | null>(null);
  const [measurements, onMeasurements] = useState<AudioMeasurements>();
  const [status, setStatus] = useState<{ state: AudioState; error?: string }>({ state: "paused" });
  const onStatus = useCallback((state: AudioState, error?: string) => setStatus({ state, error }), []);
  const resetStatus = useCallback(() => {
    onMeasurements(undefined); onObservedWpm(null); setStatus({ state: "paused" });
  }, []);
  useEffect(() => { if (!settings.readAloudEnabled) engine.release(); }, [settings.readAloudEnabled, engine.release]);

  const panel = <AudioPanel {...engine} settings={settings} theme={settings.theme} onChange={patch => {
    if (patch.readAloudVoice) resetStatus();
    onChange(patch);
  }} pauseReader={pause} mainRunning={running} selectBackend={backend => {
    resetStatus(); engine.selectBackend(backend);
  }} state={status.state} error={status.error} measurements={measurements} observedWpm={observedWpm} />;
  const audio = { title, settings, engine: engine.getEngine, onStatus, onMeasurements, onObservedWpm };
  return { audio, panel, status, observedWpm, pause, pauseRequest, resetStatus };
}
