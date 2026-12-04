"""Compare Nano FP32 playback spectra in Chromium against the WASM reference.

Run against the Vite dev server with Python Playwright and NumPy installed.
Use --assets to serve the pinned remote assets from a directory by filename.
"""
import argparse
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
from playwright.sync_api import sync_playwright


def spectrum(pcm):
    frames = np.lib.stride_tricks.sliding_window_view(pcm, 512)[::128]
    return np.abs(np.fft.rfft(frames * np.hanning(512)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://localhost:5173")
    parser.add_argument("--chromium")
    parser.add_argument("--assets", type=Path)
    parser.add_argument("--swiftshader", action="store_true")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        flags = ["--enable-unsafe-webgpu"]
        if args.swiftshader:
            flags += ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
        browser = playwright.chromium.launch(executable_path=args.chromium, args=flags)
        page = browser.new_page()
        if args.assets:
            def serve_asset(route):
                name = Path(urlsplit(route.request.url).path).name
                route.fulfill(path=args.assets / name, content_type="application/octet-stream")
            page.route("https://**/*", serve_asset)
        page.goto(args.url)
        for speaker, phrase in [("eleanor", "The kitten reads aloud."), ("otis", "A morning breeze crossed the river.")]:
            renders = []
            for provider in ["wasm", "webgpu"]:
                result = page.evaluate("""async ({speaker, phrase, provider}) => {
                  const { KokoroEngine } = await import('/src/audio/kokoro-engine.ts');
                  const { packForVoice, downloadPackAsset } = await import('/src/audio/voice-pack.ts');
                  const { PackStore, CachedAssets } = await import('/src/audio/pack-store.ts');
                  const { IndexedPackMetadata } = await import('/src/audio/pack-metadata.ts');
                  const { DEFAULT_AUDIO_SETTINGS } = await import('/src/audio/settings.ts');
                  const voice = 'kitten2_nano_fp32_' + speaker;
                  const store = new PackStore(new CachedAssets(), new IndexedPackMetadata(), downloadPackAsset);
                  const engine = new KokoroEngine(voice);
                  try {
                    await store.install(packForVoice(voice), resolve => engine.initialize(resolve, provider));
                    const words = phrase.split(' ').map((text, index) => ({text, index, metadata: []}));
                    const revision = {sessionId: 'quality', contentRevision: 0, synthesisRevision: 0, dspRevision: 0};
                    const audio = await engine.prepare(words, {...DEFAULT_AUDIO_SETTINGS, readAloudVoice: voice}, revision, words.length);
                    return {pcm: Array.from(audio.pcm), words: audio.words, provider: engine.provider};
                  } finally { engine.dispose(); }
                }""", {"speaker": speaker, "phrase": phrase, "provider": provider})
                assert result["provider"] == provider
                renders.append(result)
            cpu, gpu = renders
            assert cpu["words"] == gpu["words"] and len(cpu["words"]) == len(phrase.split())
            assert len(cpu["pcm"]) == len(gpu["pcm"])
            reference, actual = spectrum(cpu["pcm"]), spectrum(gpu["pcm"])
            # The vocoder generates random excitation. Compare spectral magnitude
            # over time so benign differences between individual samples pass.
            error = np.linalg.norm(actual - reference) / np.linalg.norm(reference)
            print(f"{speaker}: relative spectral error {error:.1%}", flush=True)
            assert error < 0.20, f"{speaker}: WebGPU diverged from the reference waveform"
        browser.close()


if __name__ == "__main__":
    main()
