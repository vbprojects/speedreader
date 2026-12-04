import { detectTwineDocument } from "./sugarcube/detect";
import { InvalidTwineStoryError, type HtmlDocumentParser } from "./sugarcube/types";
import JSZip from "jszip";
import { isTwineZip } from "./twine-formats";
import type { FileInfo } from "./types";

export class InvalidTwineArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTwineArchiveError";
  }
}

export interface TwineArchiveAsset {
  path: string;
  mimeType: string;
  data: ArrayBuffer;
}

export interface ExtractedTwinePackage {
  entryPath: string;
  file: FileInfo;
  assets: TwineArchiveAsset[];
}

function safeEntryName(entry: JSZip.JSZipObject): string {
  const original = entry.unsafeOriginalName ?? entry.name;
  if (!original || original.startsWith("/") || original.includes("\\") || original.includes("\0")
    || original.split("/").some((part) => part === "..")) {
    throw new InvalidTwineArchiveError("The Twine archive contains an unsafe file path.");
  }
  return entry.name;
}

function candidateScore(name: string): number {
  const lower = name.toLowerCase();
  if (lower === "index.html" || lower === "index.htm") return 0;
  if (/(?:^|\/)index\.html?$/u.test(lower)) return 1;
  return 2 + name.split("/").length;
}

export function assetMimeType(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase();
  return ({
    css: "text/css",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    js: "text/javascript",
    m4a: "audio/mp4",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    png: "image/png",
    svg: "image/svg+xml",
    webm: "video/webm",
    webp: "image/webp",
    woff: "font/woff",
    woff2: "font/woff2",
  } as Record<string, string>)[extension ?? ""] ?? "application/octet-stream";
}

/** Extract one unambiguous Twine document and retain its package assets. */
export async function extractTwinePackage(file: FileInfo, parseHtml?: HtmlDocumentParser): Promise<ExtractedTwinePackage | null> {
  if (!isTwineZip(file)) return null;
  let archive: JSZip;
  try {
    archive = await JSZip.loadAsync(file.data);
  } catch {
    throw new InvalidTwineArchiveError("The selected file is not a valid ZIP archive.");
  }
  const entries = Object.values(archive.files).filter((entry) => !entry.dir);
  const candidates: Array<{ entry: JSZip.JSZipObject; name: string; score: number }> = [];
  for (const entry of entries) {
    const name = safeEntryName(entry);
    if (/\.html?$/iu.test(name)) candidates.push({ entry, name, score: candidateScore(name) });
  }
  if (candidates.length === 0) throw new InvalidTwineArchiveError("The ZIP archive does not contain an HTML story.");
  candidates.sort((left, right) => left.score - right.score || left.name.localeCompare(right.name));
  let selected: { entry: JSZip.JSZipObject; file: FileInfo; score: number } | undefined;
  let invalid: InvalidTwineStoryError | undefined;
  for (const candidate of candidates) {
    if (selected && candidate.score > selected.score) break;
    let bytes: ArrayBuffer;
    let html: string;
    try {
      bytes = await candidate.entry.async("arraybuffer");
      html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      continue;
    }
    if (!/<tw-storydata\b|\btiddler\s*=/i.test(html)) continue;
    try {
      if (!detectTwineDocument(html, parseHtml)) continue;
    } catch (error) {
      if (!(error instanceof InvalidTwineStoryError)) throw error;
      invalid ??= error;
      continue;
    }
    const parts = candidate.name.split("/");
    const name = parts[parts.length - 1] || "story.html";
    if (selected) throw new InvalidTwineArchiveError("The ZIP archive contains multiple possible Twine stories. Import the intended HTML file directly.");
    selected = {
      entry: candidate.entry,
      score: candidate.score,
      file: { name, extension: name.toLowerCase().endsWith(".htm") ? "htm" : "html", mimeType: "text/html", data: bytes },
    };
  }
  if (!selected) throw new InvalidTwineArchiveError(invalid?.message ?? "The ZIP archive does not contain a supported published Twine story.");
  const assets: TwineArchiveAsset[] = [];
  for (const entry of entries) {
    if (entry === selected.entry || entry.name.startsWith("__MACOSX/") || /(?:^|\/)\.DS_Store$/u.test(entry.name)) continue;
    const bytes = await entry.async("arraybuffer");
    assets.push({ path: entry.name, mimeType: assetMimeType(entry.name), data: bytes });
  }
  return { file: selected.file, entryPath: selected.entry.name, assets };
}
