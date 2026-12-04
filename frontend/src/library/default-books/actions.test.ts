import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { test } from "node:test";
import { validateInteractions } from "../../interactions/validation";
import {
  ACTIONS_BOOK_ID,
  ACTIONS_BOOK_REVISION,
  createActionsFixture,
  createActionsStream,
} from "./actions";

test("Actions is a stable, JSON-safe interactive WordStream", () => {
  const { book, stream } = createActionsFixture(123);
  equal(book.id, ACTIONS_BOOK_ID);
  equal(book.title, "Actions");
  equal(book.format, "interactive-demo");
  equal(book.builtIn, true);
  equal(book.builtInRevision, ACTIONS_BOOK_REVISION);
  equal(stream.meta.totalWords, stream.words.length);
  equal(stream.meta.isComplete, true);
  equal(stream.chapterIndex.length, 1);
  equal(stream.presentations?.length, 2);
  deepStrictEqual(stream.presentations?.map((item) => item.boundary), [12, 34]);
  deepStrictEqual(stream.words.map((word) => word.index), stream.words.map((_, index) => index));
  deepStrictEqual(
    stream.words.filter((word) => word.formatting?.lineBreaksBefore).map((word) => [
      word.text,
      word.formatting?.lineBreaksBefore,
    ]),
    [["This", 1], ["Your", 1], ["continues", 1], ["You", 4], ["The", 1], ["The", 1], ["You", 1]]
  );

  const interactions = validateInteractions(stream.interactions, stream.words.length);
  deepStrictEqual(interactions.map((interaction) => interaction.boundary), [0, 16, 34, 47, stream.words.length]);
  deepStrictEqual(
    interactions.map((interaction) => interaction.kind),
    ["continue", "text-input", "single-choice", "text-input", "continue"]
  );
  ok(interactions.some((interaction) => interaction.kind === "text-input"));
  equal(interactions.find((interaction) => interaction.id === "actions:name")?.editPolicy, "mutable");
  equal(interactions.find((interaction) => interaction.id === "actions:path")?.editPolicy, "immutable");
  ok(interactions.every((interaction) => interaction.kind !== "text-input" || interaction.history?.kind === "value"));

  const roundTripped = JSON.parse(JSON.stringify(stream));
  deepStrictEqual(roundTripped, JSON.parse(JSON.stringify(stream)));
});

test("Actions fixtures are independent between reader sessions", () => {
  const first = createActionsStream();
  const second = createActionsStream();
  first.words[0].text = "Changed";
  const firstFormattedWord = first.words.find((word) => word.formatting);
  if (firstFormattedWord?.formatting) firstFormattedWord.formatting.lineBreaksBefore = undefined;
  first.interactions![0].prompt = "Changed";
  first.presentations![0].html = "Changed";
  equal(second.words[0].text, "Welcome");
  equal(second.words.find((word) => word.formatting)?.formatting?.lineBreaksBefore, 1);
  equal(second.interactions![0].prompt, "A tiny interactive story is ready.");
  equal(second.presentations![0].html.includes("Presentation HTML"), true);
});
