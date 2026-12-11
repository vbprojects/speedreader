// src/db/types.ts
// The `db` abstraction — one async interface implemented by multiple adapters
// (IndexedDB first; WASM/desktop/server later). The Library and Reader only
// depend on this interface, so storage can be swapped without touching them.

import type { WordStream, Word, ChapterEntry } from "../epub/types";
import type { StorySlot } from "./story-slots";
import type { InteractionRecord, ReaderInteraction } from "../interactions/types";
import type { HtmlPresentation } from "../presentation/types";
import type { EngineTrigger } from "../engine-events/types";
import type { ReaderEngineEvent } from "../engine-events/types";
import type { ReaderSettings } from "../settings/types";
import type { StoredTwineSource } from "../ingestion/sugarcube/types";
import type { ForeignProvenance } from "../foreign-libraries/types";

/** A cover image stored with a book (browser-safe Blob). */
export interface CoverImage {
  blob: Blob;
  mimeType: string;
}

/** Library book metadata (format-agnostic). */
export interface Book {
  presenterSelection?: import("../presenters/types").PresenterSelection;
  /** SHA-256 of the source file bytes — deterministic identity. */
  id: string;
  title: string;
  author: string;
  /** Format identifier, e.g. "epub", "pdf-ocr". */
  format: string;
  /** When the book was added (epoch ms). */
  addedAt: number;
  /** Soft removal keeps progress and source data recoverable until explicitly deleted. */
  removedAt?: number;
  wordCount: number;
  chapterCount: number;
  /** Parser version used to produce the cached stream (cache invalidation). */
  parserVersion: number;
  /** Optional embedded cover art. */
  cover?: CoverImage;
  /** Non-fatal caveats reported while importing this book. */
  ingestionWarnings?: string[];
  /** External catalog provenance, stored separately from content identity. */
  foreignSource?: ForeignProvenance;
  /** Non-secret configuration for an imported interactive source. */
  interactiveConfig?: Record<string, unknown>;
  /** Format-specific state snapshot (e.g. { totalPages: 120, lastProcessedPage: 12 }). */
  formatState?: Record<string, unknown>;
  /** True for content bundled by the application rather than imported by the user. */
  builtIn?: boolean;
  /** Revision of the bundled content used to seed this book. */
  builtInRevision?: number;
}

/** Durable per-book reader state (rehydrated on reopen). */
export interface ReaderState {
  bookId: string;
  /** Current word index. */
  position: number;
  /** When the book was last opened (epoch ms). */
  lastOpenedAt: number;
  /** Per-reader settings overrides (merged over global on open). */
  settings: ReaderSettings;
  /** Format-specific interactive/resumption state (e.g., page cursor, session ID). */
  formatState?: Record<string, unknown>;
  /** IDs of blocking interactions completed by this reader. */
  completedInteractionIds?: string[];
  /** Persisted responses for the interaction nodes in the cached stream. */
  interactionRecords?: InteractionRecord[];
  /** Nonblocking engine triggers already dispatched for this reader. */
  deliveredTriggerIds?: string[];
  /** Durably queued events awaiting acknowledgement by the active engine. */
  pendingEngineEvents?: ReaderEngineEvent[];
}

/** A stored stream record (full stream for now; chunked later). */
export interface StoredStream {
  bookId: string;
  stream: WordStream;
}

/** Executable interactive source kept separately from derived reader data. */
export type StoredInteractiveSource = StoredTwineSource;

/**
 * The db interface. All methods async. Adapters implement this contract so
 * the client (IndexedDB), WASM, desktop, and server backends are swappable.
 */
export interface StoredSourceFile {
  bookId: string;
  name: string;
  extension: string;
  mimeType?: string;
  data: ArrayBuffer;
}
export interface Db {
  getSourceFile(bookId: string): Promise<StoredSourceFile | null>;
  saveSourceFile(source: StoredSourceFile): Promise<void>;

  // ---- Books ----
  getBook(id: string): Promise<Book | null>;
  getBooks(): Promise<Book[]>;
  addBook(book: Book): Promise<void>;
  updateBook(id: string, patch: Partial<Book>): Promise<void>;
  deleteBook(id: string): Promise<void>;

  // ---- Interactive executable sources ----
  getInteractiveSource(bookId: string): Promise<StoredInteractiveSource | null>;
  saveInteractiveSource(source: StoredInteractiveSource): Promise<void>;
  deleteInteractiveSource(bookId: string): Promise<void>;

  // ---- Streams ----
  getStream(bookId: string): Promise<WordStream | null>;
  saveStream(bookId: string, stream: WordStream): Promise<void>;
  /** Append words incrementally to an existing stream or initialize if none exists. */
  appendStreamWords(
    bookId: string,
    words: Word[],
    options?: {
      blocks?: import("../presenters/types").SemanticBlock[];
    chapterUpdates?: ChapterEntry[];
      interactions?: ReaderInteraction[];
      presentations?: HtmlPresentation[];
      triggers?: EngineTrigger[];
      isComplete?: boolean;
      totalWordsExpected?: number;
    }
  ): Promise<WordStream>;

  // ---- Published Twine saves (optional for non-browser/test adapters) ----
  storySlots?(bookId: string, special?: "auto" | "quick" | "recovery"): Promise<StorySlot[]>;
  writeSlot?(slot: StorySlot, expected: string | null): Promise<void>;
  loadPublishedStorage?(bookId: string, sourceHash: string): Promise<import("../ingestion/sugarcube/storage-protocol").LoadedPublished>;
  commitPublishedStorage?(bookId: string, batch: import("../ingestion/sugarcube/storage-protocol").PublishedCommit): Promise<void>;
  getPublishedStorageUsage?(): Promise<import("./published-storage").PublishedStorageUsage>;
  inspectPublishedRecovery?(bookId: string, sourceHash: string): Promise<import("./published-storage").PublishedRecovery>;
  replacePublishedStorage?(bookId: string, replacement: import("./published-storage").PublishedReplacement): Promise<void>;

  // ---- Reader state ----
  getReaderState(bookId: string): Promise<ReaderState | null>;
  restoreReadingPosition?(bookId: string, expected: number | null, position: number): Promise<void>;
  saveReaderState(state: ReaderState): Promise<void>;
  /** Atomically merge a partial update without erasing format-owned state. */
  patchReaderState(
    bookId: string,
    patch: Partial<Omit<ReaderState, "bookId">>,
    expectedRevision?: string | null,
  ): Promise<ReaderState | null>;
  deleteReaderState(bookId: string): Promise<void>;

  /** Atomically delete everything owned by a book, including executable source. */
  deleteBookCascade(bookId: string): Promise<void>;
}
