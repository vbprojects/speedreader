import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { assumeBranch, harloweChecks, passageChecks } from "./passage-checks";

test("force a nested SugarCube alternative through its enclosing branches", () => {
  const source = '<<if $flag>>A<<elseif $stats.strength > 10>><<if _key>>B<<else>>C<</if>><</if>>';
  const checks = passageChecks(source);
  deepEqual(checks.map(c => c.refs), [["$flag"], ["$stats.strength"], ["_key"], []]);
  equal(assumeBranch(source, checks[3]), '<<if false>>A<<elseif true>><<if false>>B<<else>>C<</if>><</if>>');
});

test("skip literal examples and preserve quoted macro delimiters", () => {
  const source = '/* <<if $hidden>> */<<if $answer is ">> $literal">>yes<</if>>';
  const checks = passageChecks(source);
  deepEqual(checks.map(c => c.refs), [["$answer"]]);
  equal(assumeBranch(source, checks[0]), '/* <<if $hidden>> */<<if true>>yes<</if>>');
});

test("Harlowe assumptions preserve hooks and balance calls in the condition", () => {
  const source = '(unless:(either: $flag, false))[Hello]';
  const checks = harloweChecks(source);
  deepEqual(checks[0].refs, ["$flag"]);
  equal(assumeBranch(source, checks[0]), '(unless:false)[Hello]');
});

test("forcing a nested Harlowe hook also opens the outer gate", () => {
  const source = "(if: $player's money > 10)[outer (unless: $blocked)[inner]]";
  const checks = harloweChecks(source);
  equal(assumeBranch(source, checks[1]), "(if:true)[outer (unless:false)[inner]]");
});
