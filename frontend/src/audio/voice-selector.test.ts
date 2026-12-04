import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceSelector } from "./VoiceSelector";

test("Kitten selector exposes all eight voices, precision choices and its model card", () => {
  const html = renderToStaticMarkup(createElement(VoiceSelector, { voice: "kitten_nano_int8_hugo", onChange: () => {} }));
  assert.match(html, /value="kitten" selected/);
  assert.match(html, /aria-label="KittenTTS voice"/);
  assert.match(html, /value="Hugo" selected/);
  for (const name of ["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]) assert.match(html, new RegExp(`>${name}</option>`));
  assert.match(html, /aria-label="KittenTTS quality"/);
  assert.match(html, /INT8 · 24.4 MB/);
  assert.match(html, /FP32 · 56.8 MB/);
  assert.match(html, /Selected voice model and license/);
});


test("Piper shows only the voices in the selected size with individual model sizes", () => {
  const html = renderToStaticMarkup(createElement(VoiceSelector, { voice: "piper_en_US-ryan-high", onChange: () => {} }));
  assert.match(html, /High quality · US English voices/);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 3);
  assert.match(html, /ryan <small>[\d.]+ MB/);
  assert.doesNotMatch(html, /amy <small>|unavailable/);
});

test("Pico lists its own speakers and identifies full precision for WebGPU", () => {
  const html = renderToStaticMarkup(createElement(VoiceSelector, { voice: "kitten2_pico_fp32_frank", onChange: () => {} }));
  assert.match(html, /value="Frank" selected/);
  assert.match(html, /FP32 · [\d.]+ MB · CPU or WebGPU/);
  assert.doesNotMatch(html, />Martha<|>Hugo</);
});
