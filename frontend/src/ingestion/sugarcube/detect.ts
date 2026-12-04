import { assertFileSize } from "../limits";
import { isHtmlFile, TWINE_ENGINES, TWINE_FORMATS, type TwineEngine, type TwineFormat } from "../twine-formats";
import {
  InvalidTwineStoryError, TWINE_EXECUTABLE_WARNING, SUGARCUBE_EXECUTABLE_WARNING, SUGARCUBE_RUNTIME_FORMAT,
  SUGARCUBE_SOURCE_SCHEMA_VERSION, type DetectedSugarCubeSource, type HtmlDocumentParser,
  type DetectedTwineSource, type TwineSourceInput, type TwineStoryMetadata,
} from "./types";

const MAX_METADATA_LENGTH = 4_096;

function parseInBrowser(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function attribute(element: Element, name: string, required = false): string | undefined {
  const value = element.getAttribute(name)?.trim();
  if (!value && required) throw new InvalidTwineStoryError(`Twine story data is missing ${name}`);
  if (value && value.length > MAX_METADATA_LENGTH) throw new InvalidTwineStoryError(`Twine story data ${name} is too long`);
  return value || undefined;
}

function hasRuntime(doc: Document, engine: TwineEngine): boolean {
  if (engine === "SugarCube") return !!doc.querySelector("script#script-sugarcube");
  // Twine archives include the author's twine/javascript passages, even when
  // they contain no playable runtime. Only look at scripts outside story data.
  return Array.from(doc.scripts).some(script => !script.closest("tw-storydata, #storeArea")
    && /^(?:module|(?:text|application)\/javascript)?$/i.test(script.type)
    && Boolean(script.src || script.textContent?.trim()));
}

interface DetectedTwineDocument {
  format: TwineFormat;
  story: TwineStoryMetadata;
}

/** Inspect the inert publication, including Twine 1's tiddler store. */
export function detectTwineDocument(html: string, parseHtml: HtmlDocumentParser = parseInBrowser, engineFilter?: TwineEngine): DetectedTwineDocument | null {
  const doc = parseHtml(html);
  const data = doc.querySelector("tw-storydata");
  if (!data) {
    const classic = doc.querySelector("#storeArea");
    const store = classic ?? doc.querySelector("#store-area");
    if (!store?.querySelector("[tiddler]")) return null;
    const engine = doc.querySelector("script#script-sugarcube") ? "SugarCube"
      : (["Sugarcane", "Jonah"] as const).find(name => name.toLowerCase() === doc.title.trim().toLowerCase());
    if (!engine || (engineFilter && engine !== engineFilter) || !hasRuntime(doc, engine)) return null;
    const title = store.querySelector('[tiddler="StoryTitle"]')?.textContent?.trim()
      || (classic ? doc.title.trim() : "");
    if (!title) throw new InvalidTwineStoryError("Missing Twine 1 StoryTitle passage");
    return { format: TWINE_FORMATS[engine], story: { title: title.slice(0, MAX_METADATA_LENGTH), ifid: "", startNode: "Start",
      formatVersion: doc.querySelector('meta[name="version"]')?.getAttribute("content") ?? undefined } };
  }

  const format = attribute(data, "format")?.toLowerCase();
  // Some early Twine 2 builds omit format metadata. Use the engine's own shell.
  const engine = format ? TWINE_ENGINES.find(name => name.toLowerCase() === format)
    : doc.querySelector("script#script-sugarcube") ? "SugarCube"
    : doc.querySelector('script[data-main="harlowe"]') ? "Harlowe"
    : undefined;
  if (!engine || (engineFilter && engine !== engineFilter)) return null;
  if (!hasRuntime(doc, engine)) throw new InvalidTwineStoryError(`Published ${engine} HTML is missing its bundled runtime`);
  return { format: TWINE_FORMATS[engine], story: {
    title: attribute(data, "name", true)!,
    ifid: attribute(data, "ifid", engine === "SugarCube") ?? "",
    startNode: attribute(data, "startnode", true)!,
    formatVersion: attribute(data, "format-version"),
  } };
}

export function detectTwineSource({ file, sourceHash, parseHtml }: TwineSourceInput, engineFilter?: TwineEngine): DetectedTwineSource | null {
  assertFileSize(file.data.byteLength);
  if (!isHtmlFile(file)) return null;
  if (!/^[a-f0-9]{64}$/i.test(sourceHash)) throw new InvalidTwineStoryError("Twine source hash must be a SHA-256 hex digest");
  let html: string;
  try { html = new TextDecoder("utf-8", { fatal: true }).decode(file.data); }
  catch { throw new InvalidTwineStoryError("Published Twine HTML must be valid UTF-8"); }
  const detected = detectTwineDocument(html, parseHtml, engineFilter);
  if (!detected) return null;
  const hash = sourceHash.toLowerCase();
  return { source: { ...detected, bookId: hash, sourceHash: hash, html, mimeType: "text/html", schemaVersion: SUGARCUBE_SOURCE_SCHEMA_VERSION },
    warning: detected.format === SUGARCUBE_RUNTIME_FORMAT ? SUGARCUBE_EXECUTABLE_WARNING : TWINE_EXECUTABLE_WARNING };
}

// Retain the SugarCube-only entry points for existing ingestion integrations.
export function detectSugarCubeDocument(html: string, parseHtml?: HtmlDocumentParser): TwineStoryMetadata | null {
  return detectTwineDocument(html, parseHtml, "SugarCube")?.story ?? null;
}
export function detectSugarCubeSource(input: TwineSourceInput): DetectedSugarCubeSource | null {
  const detected = detectTwineSource(input, "SugarCube");
  if (detected?.source.format !== SUGARCUBE_RUNTIME_FORMAT) return null;
  return { source: { ...detected.source, format: SUGARCUBE_RUNTIME_FORMAT }, warning: SUGARCUBE_EXECUTABLE_WARNING };
}
