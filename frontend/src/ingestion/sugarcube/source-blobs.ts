import type { StoredTwineSource } from "./types";

/** Keep large payloads out of the inline structured clone used by IndexedDB and postMessage. */
export function storyBlobs(source: StoredTwineSource) {
  return {
    html: new Blob([source.html], { type: source.mimeType }),
    assets: source.assets?.map(asset => ({ ...asset, data: new Blob([asset.data], { type: asset.mimeType }) })),
  };
}
