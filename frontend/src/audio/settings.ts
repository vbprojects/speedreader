import { DEFAULT_VOICE, isPiperVoice, isKittenVoice } from "./voice-catalog";
import { CPU_PHRASE_WORDS, DEFAULT_PHRASE_WORDS, PHRASE_BREAKS, type PhraseBreaks } from "./phrase-boundary";
/** Persisted preferences only; installation and playback state live elsewhere. */
export interface AudioSettings {
  readAloudEnabled: boolean;
  readAloudInBackground: boolean;
  readAloudVoice: string;
  phraseBreaks: PhraseBreaks;
  cpuPhraseWords: number;
  kokoroPacing: number;
  speechCompression: number;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  readAloudEnabled: false,
  readAloudInBackground: true,
  readAloudVoice: DEFAULT_VOICE,
  phraseBreaks: "balanced",
  cpuPhraseWords: DEFAULT_PHRASE_WORDS,
  kokoroPacing: 1,
  speechCompression: 1,
};

/** Invalid overrides are omitted, so per-book settings retain valid inheritance. */
export function audioSettingsPatch(value: unknown): Partial<AudioSettings> {
  if (!value || typeof value !== "object") return {};
  const input = value as Record<string, unknown>;
  const result: Partial<AudioSettings> = {};
  if (typeof input.readAloudInBackground === "boolean") result.readAloudInBackground = input.readAloudInBackground;
  if (typeof input.readAloudEnabled === "boolean") result.readAloudEnabled = input.readAloudEnabled;
  if (typeof input.readAloudVoice === "string" && (isPiperVoice(input.readAloudVoice) || isKittenVoice(input.readAloudVoice) || /^[ab][fm]_[a-z0-9_]{1,48}$/.test(input.readAloudVoice))) {
    result.readAloudVoice = input.readAloudVoice;
  }
  if (typeof input.phraseBreaks === "string" && Object.prototype.hasOwnProperty.call(PHRASE_BREAKS, input.phraseBreaks)) {
    result.phraseBreaks = input.phraseBreaks as PhraseBreaks;
  }
  const count = input.cpuPhraseWords;
  if (typeof count === "number" && Number.isInteger(count) && count >= CPU_PHRASE_WORDS.min && count <= CPU_PHRASE_WORDS.max) result.cpuPhraseWords = count;
  for (const key of ["kokoroPacing", "speechCompression"] as const) {
    const n = input[key];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0.5 && n <= 4) result[key] = n;
  }
  return result;
}
