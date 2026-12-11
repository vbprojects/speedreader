import { deepEqual, equal, throws } from "node:assert/strict";
import { test } from "node:test";
import { forceResult, passageCalls } from "./function-results";

test("force a dotted call in expressions while keeping quoted examples, prose and arguments", () => {
  const source = 'random.random() <<set $n to random.random(setup.roll())>><<= "random.random()">>';
  const calls = passageCalls(source, false);
  deepEqual(calls.map(c => c.name), ["random.random", "setup.roll"]);
  equal(forceResult(source, calls, "random.random", "1", false),
    'random.random() <<set $n to (() => 1)(setup.roll())>><<= "random.random()">>');
  throws(() => forceResult(source, calls, "setup.roll", "undefined", false));
});

test("Harlowe nested and repeated random calls retain surrounding macro syntax", () => {
  const source = '(if:(random:1,(random:4,9)) > 3)[(random:1,2)] `(random:0,5)`';
  equal(forceResult(source, passageCalls(source, true), "random", "1", true),
    '(if:(either:1) > 3)[(either:1)] `(random:0,5)`');
});
