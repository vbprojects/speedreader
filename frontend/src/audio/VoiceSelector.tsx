import { useId } from "react";
import { DEFAULT_VOICE, KITTEN_FAMILIES, KITTEN_VOICES, PIPER_VOICES, QUALITY_LABELS, kittenVoice, piperVoice } from "./voice-catalog";

const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);
const piperQualities = Object.entries(QUALITY_LABELS).flatMap(([quality, label]) => {
  const voices = PIPER_VOICES.filter(voice => voice.quality === quality);
  if (!voices.length) return [];
  const sizes = voices.map(voice => voice.modelBytes);
  const min = megabytes(Math.min(...sizes)), max = megabytes(Math.max(...sizes));
  return [{ quality, label, voices, size: min === max ? min : `${min}–${max}` }];
});

export function VoiceSelector({ voice, onChange, disabled = false }: {
  voice: string; onChange(voice: string): void; disabled?: boolean;
}) {
  const radioName = useId();
  const kitten = kittenVoice(voice);
  const selected = piperVoice(voice);
  const quality = piperQualities.find(group => group.quality === selected?.quality);
  function changeFamily(id: string) {
    if (id === "piper") return onChange(DEFAULT_VOICE);
    if (id === "kokoro") return onChange("af_heart");
    const voices = KITTEN_VOICES.filter(entry => entry.family.id === id);
    const samePrecision = voices.filter(entry => entry.variant.id === kitten?.variant.id);
    const candidates = samePrecision.length ? samePrecision : voices;
    onChange((candidates.find(entry => entry.name === kitten?.name) ?? candidates[0]).id);
  }
  return <div>
    <label>Speech model <select aria-label="Speech model" disabled={disabled}
      value={kitten?.family.id ?? (selected ? "piper" : "kokoro")} onChange={event => changeFamily(event.target.value)}>
      <option value="piper">Piper</option>
      {KITTEN_FAMILIES.map(family => <option key={family.id} value={family.id}>{family.label}</option>)}
      <option value="kokoro">Kokoro · Heart</option>
    </select></label>
    {kitten && <>
      <label>English voice <select aria-label="KittenTTS voice" disabled={disabled} value={kitten.name}
        onChange={event => onChange(KITTEN_VOICES.find(entry => entry.family === kitten.family && entry.name === event.target.value && entry.variant === kitten.variant)!.id)}>
        {kitten.family.voices.map(entry => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
      </select></label>
      <label>Weight precision <select aria-label="KittenTTS quality" disabled={disabled} value={kitten.variant.id}
        onChange={event => onChange(KITTEN_VOICES.find(entry => entry.family === kitten.family && entry.name === kitten.name && entry.variant.id === event.target.value)!.id)}>
        {kitten.family.variants.map(variant => <option key={variant.id} value={variant.id}>
          {variant.label} · {megabytes(variant.model.bytes + (variant.weights?.bytes ?? 0))} MB · {variant.id === "fp32" ? "CPU or WebGPU" : "CPU"}
        </option>)}
      </select></label>
      <a href={kitten.variant.modelCard}>Selected voice model and license</a>
    </>}
    {selected && quality && <>
      <label>Model quality and size <select aria-label="Piper quality" disabled={disabled} value={quality.quality}
        onChange={event => {
          const group = piperQualities.find(entry => entry.quality === event.target.value)!;
          onChange((group.voices.find(entry => entry.name === selected.name) ?? group.voices[0]).id);
        }}>
        {piperQualities.map(group => <option key={group.quality} value={group.quality}>
          {group.label} · {group.size} MB · {group.voices.length} voices
        </option>)}
      </select></label>
      <fieldset className="piper-voices" disabled={disabled}>
        <legend>{quality.label} quality · US English voices</legend>
        <div>{quality.voices.map(entry => <label key={entry.id}>
          <input type="radio" name={radioName} checked={entry.id === voice} onChange={() => onChange(entry.id)} />
          <span>{entry.name.replace(/_/g, " ")} <small>{megabytes(entry.modelBytes)} MB</small></span>
        </label>)}</div>
      </fieldset>
      <a href={selected.modelCard}>Selected voice model and license</a>
    </>}
  </div>;
}
