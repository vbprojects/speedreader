import type { FileInfo } from "../types";

import { TWINE_FORMATS, type TwineFormat } from "../twine-formats";

export const SUGARCUBE_RUNTIME_FORMAT = TWINE_FORMATS.SugarCube;
export const SUGARCUBE_SOURCE_SCHEMA_VERSION = 1 as const;

export const TWINE_EXECUTABLE_WARNING =
  "Published stories run author JavaScript in an isolated frame.";

export const SUGARCUBE_EXECUTABLE_WARNING =
  TWINE_EXECUTABLE_WARNING + " The native story reader supports declarative actions.";

export interface TwineStoryMetadata {
  title: string;
  ifid: string;
  startNode: string;
  formatVersion?: string;
}

export interface StoredTwineSource<F extends TwineFormat = TwineFormat> {
  bookId: string;
  format: F;
  schemaVersion: typeof SUGARCUBE_SOURCE_SCHEMA_VERSION;
  mimeType: "text/html";
  /** Decoded published story document, including its story runtime. */
  html: string;
  /** SHA-256 of the original file or the content-addressed folder manifest. */
  sourceHash: string;
  story: TwineStoryMetadata;
  /** Original HTML path in the package, used for relative assets. */
  entryPath?: string;
  assets?: StoredSugarCubeAsset[];
}

export type StoredSugarCubeSource = StoredTwineSource<typeof SUGARCUBE_RUNTIME_FORMAT>;

export interface StoredSugarCubeAsset {
  path: string;
  mimeType: string;
  data: ArrayBuffer;
}

/** Format-owned state stored in ReaderState.formatState, never on Book. */
export interface SugarCubeReaderState extends Record<string, unknown> {
  schemaVersion: 1;
  sourceHash: string;
  saveApi: "base64" | "legacy-serialize";
  /** Opaque payload returned by the story's bundled SugarCube runtime. */
  save: string;
  lastSnapshotId?: string;
  lastTurn?: number;
}

export interface DetectedSugarCubeSource {
  source: StoredSugarCubeSource;
  warning: typeof SUGARCUBE_EXECUTABLE_WARNING;
}

export type HtmlDocumentParser = (html: string) => Document;

export interface TwineSourceInput {
  file: FileInfo;
  sourceHash: string;
  parseHtml?: HtmlDocumentParser;
}

export type SugarCubeStoryMetadata = TwineStoryMetadata;
export type SugarCubeSourceInput = TwineSourceInput;
export interface DetectedTwineSource {
  source: StoredTwineSource;
  warning: string;
}

export class InvalidTwineStoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTwineStoryError";
  }
}

export { InvalidTwineStoryError as InvalidSugarCubeStoryError };
