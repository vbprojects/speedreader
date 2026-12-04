import { test } from "node:test";
import assert from "node:assert/strict";
import { phraseBudget, phraseWordCount } from "./phrase-boundary";
const words = (text: string) => text.split(" ").map((text, index) => ({ text, index, metadata: [] }));

test("groups short sentences rather than synthesizing each sentence separately", () => {
  const source = words("This is the first short sentence. This is the second short sentence. An unfinished tail");
  assert.equal(phraseWordCount(source), 12);
  assert.equal(source[5].text, "sentence.");
  assert.equal(source[11].text, "sentence.");
});
test("respects the word budget and uses the last complete sentence within it", () => {
  const source = words("This is the first short sentence. This is the second short sentence. An unfinished tail");
  assert.equal(phraseWordCount(source, 10), 6);
  assert.equal(phraseWordCount(words("one two three")), 3);
  assert.equal(phraseWordCount(Array.from({ length: 30 }, (_, index) => ({ text: "word", index, metadata: [] }))), 24);
});

test("sentence and clause modes keep quoted punctuation, titles, and decimal numbers together", () => {
  const source = words('Dr. Moon spent 2.50 dollars, then asked, “Ready?” She nodded.');
  assert.equal(phraseWordCount(source, 24, "balanced"), source.length);
  assert.equal(phraseWordCount(source, 24, "sentence"), 8);
  assert.equal(phraseWordCount(source, 24, "clause"), 5);
  assert.equal(phraseWordCount(words("When the door opened, everyone inside the room went quiet"), 7), 4);
});

test("paragraphs and dialogue turns end even a short balanced phrase", () => {
  assert.equal(phraseWordCount(words('“Wait!” “Why?” she asked.')), 1);
  const source = words("Unfinished Next paragraph here.");
  const formatted = source.map((word, i) => i === 1 ? { ...word, formatting: { lineBreaksBefore: 2 } } : word);
  for (const mode of ["balanced", "sentence", "clause"] as const) assert.equal(phraseWordCount(formatted, 24, mode), 1);
});

test("an open stream waits for a break and can speak a full window of unpunctuated words", () => {
  assert.equal(phraseWordCount(words("a quiet morning"), 8, "balanced", true), 0);
  assert.equal(phraseWordCount(words("a quiet morning, the beginning"), 8, "sentence", true), 0);
  assert.equal(phraseWordCount(words("a quiet morning, the beginning"), 8, "clause", true), 3);
  assert.equal(phraseWordCount(words("a b c d e f g h"), 8, "balanced", true), 8);
});

test("the selected word limit follows the active inference backend", () => {
  assert.equal(phraseBudget("wasm", 96), 96);
  assert.equal(phraseBudget("webgpu", 96), 24);
});
