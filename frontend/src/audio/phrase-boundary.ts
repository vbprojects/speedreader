import type { Word } from "../epub/types";
import { endsSentence } from "../display/sentence-navigation";

export const PHRASE_BREAKS = { balanced: "Balanced", sentence: "One sentence", clause: "Short clauses" } as const;
export type PhraseBreaks = keyof typeof PHRASE_BREAKS;
export const DEFAULT_PHRASE_WORDS = 24;
export const CPU_PHRASE_WORDS = { min: 8, max: 96 } as const;

export function phraseBudget(provider: string | null, cpuPhraseWords: number) {
  return provider === "wasm" ? cpuPhraseWords : DEFAULT_PHRASE_WORDS;
}

function changed(previous: Word, next: Word, key: string) {
  return previous.metadata.find(entry => entry.attribute === key)?.value !== next.metadata.find(entry => entry.attribute === key)?.value;
}

function boundary(word: Word, next?: Word) {
  if ((word.formatting?.lineBreaksAfter ?? 0) > 1 || (next?.formatting?.lineBreaksBefore ?? 0) > 1 ||
      next && ["chapterId", "paragraphId", "postId", "llmTurnId"].some(key => changed(word, next, key))) return "paragraph";
  const opensQuote = next && /^[“«"]/u.test(next.text);
  if (opensQuote && (/[.!?…][”»"]$/u.test(word.text) || next.formatting?.lineBreaksBefore || word.formatting?.lineBreaksAfter)) return "paragraph";
  if (endsSentence(word.text) || next && changed(word, next, "sentenceId")) return "sentence";
  if (/[,;:–—][”’"')\]]*$/u.test(word.text) || opensQuote || next && /^[—–]/u.test(next.text)) return "clause";
}

/** Choose a whole-word prefix. At a partial live tail, zero means wait for more text. */
export function phraseWordCount(words: readonly Word[], maximum = DEFAULT_PHRASE_WORDS, mode: PhraseBreaks = "balanced", liveTail = false): number {
  const limit = Math.min(words.length, maximum);
  let sentence = 0, clause = 0;
  for (let i = 0; i < limit; i++) {
    const kind = boundary(words[i], words[i + 1]);
    if (kind === "paragraph") return i + 1;
    if (kind === "sentence") {
      if (mode !== "balanced") return i + 1;
      sentence = i + 1;
    } else if (kind === "clause") {
      if (mode === "clause") return i + 1;
      clause = i + 1;
    }
  }
  if (sentence) return sentence;
  if (limit === maximum) return clause || limit;
  return liveTail ? 0 : limit;
}
