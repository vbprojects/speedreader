import kittenCatalog from "./kitten-catalog.json";
import kitten2Catalog from "./kitten2-catalog.json";
import catalog from "./piper-catalog.json";
export const DEFAULT_VOICE = "piper_lessac";
export const PIPER_VOICES = catalog.voices;
export const PIPER_ROOT = `https://huggingface.co/rhasspy/piper-voices/resolve/${catalog.revision}/`;
export const QUALITY_LABELS: Record<string, string> = { x_low: "Extra low", low: "Low", medium: "Medium", high: "High" };
export function piperVoice(id: string) { return PIPER_VOICES.find(voice => voice.id === id); }
export function isPiperVoice(id: string): boolean { return piperVoice(id) !== undefined; }
type ModelAsset = typeof kittenCatalog.variants[number]["model"];
interface KittenVariant {
  id: string;
  label: string;
  model: ModelAsset;
  weights?: ModelAsset;
  phaseCastOffset?: number;
  voice: ModelAsset;
  modelCard: string;
}
interface KittenFamily {
  id: string;
  label: string;
  version: string;
  voices: typeof kittenCatalog.voices;
  variants: KittenVariant[];
}

export const KITTEN_FAMILIES: KittenFamily[] = [
  { id: "kitten", label: "KittenTTS 0.8 Nano", ...kittenCatalog },
  ...kitten2Catalog.map(family => {
    const graphUrl = family.id === "kitten2_nano"
      ? new URL("./vendor/kitten2-nano-fp32.onnx", import.meta.url).href
      : new URL("./vendor/kitten2-pico-fp32.onnx", import.meta.url).href;
    const variants = [...family.variants, {
      id: "fp32", label: "FP32", model: { ...family.fp32Graph, url: graphUrl }, weights: family.fp32Weights,
    }];
    return {
      id: family.id, label: family.label, version: "2",
      voices: family.voices.map(name => ({ name, key: name.toLowerCase(), speedPrior: 1 })),
      variants: variants.map(variant => ({ ...variant, modelCard: family.modelCard, voice: family.voice })),
    };
  }),
];
export const KITTEN_VOICES = KITTEN_FAMILIES.flatMap(family => family.variants.flatMap(variant =>
  family.voices.map(voice => ({
    ...voice, family, variant,
    id: `${family.id === "kitten" ? "kitten_nano" : family.id}_${variant.id}_${voice.name.toLowerCase()}`,
  }))
));
export function kittenVoice(id: string) { return KITTEN_VOICES.find(voice => voice.id === id); }
export function requiresCpu(id: string): boolean {
  const voice = kittenVoice(id);
  return voice !== undefined && voice.variant.id !== "fp32";
}
export function isKittenVoice(id: string): boolean { return kittenVoice(id) !== undefined; }
export function speechModelLabel(id: string): string { return isPiperVoice(id) ? "Piper" : isKittenVoice(id) ? "KittenTTS" : "Kokoro"; }
export function voiceLabel(id: string): string {
  const kitten = kittenVoice(id);
  if (kitten) return `${kitten.family.label} · English · ${kitten.name} · ${kitten.variant.label}`;
  const voice = piperVoice(id);
  return voice ? `Piper · English (US) · ${voice.name} · ${QUALITY_LABELS[voice.quality]}` : "Kokoro · English · Heart";
}
