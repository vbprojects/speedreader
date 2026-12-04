import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { possibleDestinations } from "./passage-destinations";
import type { TwineEngine } from "../twine-formats";

function outgoing(engine: TwineEngine, source: string, partial = "") {
  const catalog = new Map(Object.entries({ Start: source, Left: "[[Ending]]", Right: "", Ending: "", Partial: partial }));
  return possibleDestinations("Start", catalog, engine).sort();
}
test("follows direct conditional and random alternatives, including shared markup, once", () => {
  const source = '<<if $key>><<set $dest to "Left">><<else>><<set $dest = either("Right", "Left")>><</if>>' +
    '<<goto $dest>><<include [[Partial]]>><!-- [[Ending]] -->[[missing]]';
  deepEqual(outgoing("SugarCube", source, '<<include "Start">> [[back|Start]] [[Right<-again][$key = false]]'), ["Left", "Right", "Start"]);
  deepEqual(outgoing("SugarCube", '<<button "Ending" "Left">>Click<</button>><<textbox "$n" "" "Right">>'), ["Left", "Right"]);
});
test("recognizes direct branches in Harlowe, Chapbook, and Snowman", () => {
  deepEqual(outgoing("Harlowe", '(if:false)[[[Left]]](link-goto:"It\'s time", (either: "Right","Left"))'), ["Left", "Right"]);
  deepEqual(outgoing("Chapbook", "{link to: 'Right', label: 'Ending'} {embed passage: 'Partial'}", "[[Left]]"), ["Left", "Right"]);
  deepEqual(outgoing("Snowman", '<% if (s.flag) { %>[[left->Left]]<% } %><button onclick="story.show(\'Right\')">go</button>'), ["Left", "Right"]);
});
