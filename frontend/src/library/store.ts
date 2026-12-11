// src/library/store.ts
// LibraryStore — coordinates import (hash → ingest → metadata → persist),
// listing, opening (cached rehydrate), and removal. Backed by the `db`
// abstraction (IndexedDB adapter). The Library UI depends only on this.

import type { Db, Book, ReaderState } from "../db/types";
import type { FileInfo, IngestionEngine } from "../ingestion";
import { sha256 } from "./hash";
import type { ImportResult, OpenableBook } from "./types";
import { ACTIONS_BOOK_ID, ACTIONS_BOOK_REVISION, createActionsFixture } from "./default-books/actions";
import { BLUESKY_JETSTREAM_BOOK_ID, BLUESKY_JETSTREAM_BOOK_REVISION, createBlueskyJetstreamFixture } from "./default-books/bluesky-jetstream";
import {
  LLM_CHAT_BOOK_ID,
  LLM_CHAT_BOOK_REVISION,
  createLlmChatFixture,
  createLlmChatState,
  createLlmChatStream,
} from "./default-books/llm-chat";
import type { InteractiveFormat } from "../ingestion/interactive";
import type { ReaderEngineEvent } from "../engine-events/types";
import type { ForeignInteractivePlan, ForeignProvenance } from "../foreign-libraries";
import { ForeignLibraryError } from "../foreign-libraries";
import { normalizeOpenAIBaseUrl, OPENAI_COMPATIBLE_FORMAT } from "../ingestion/openai-compatible";
import { assertFileSize } from "../ingestion/limits";
import { isHtmlFile, TWINE_FORMATS, type TwineEngine } from "../ingestion/twine-formats";
import { extractTwinePackage, type TwineArchiveAsset } from "../ingestion/twine-archive";
import {
  detectTwineSource,
  detectTwineDocument,
  InvalidTwineStoryError,
  SUGARCUBE_RUNTIME_FORMAT,
  type HtmlDocumentParser,
  type StoredSugarCubeSource,
  type StoredTwineSource,
} from "../ingestion/sugarcube";

/** Bump when the parser output shape changes → cached streams re-ingest. */
export const PARSER_VERSION = 2;

export class LibraryStore {
  private activeFormats = new Map<string, InteractiveFormat<unknown, Record<string, unknown>>>();

  constructor(
    private db: Db,
    private engine: IngestionEngine
  ) {}

  /** List all books (metadata only). */
  async getBooks(): Promise<Book[]> {
    const books = await this.db.getBooks();
    return books.filter((book) => book.removedAt == null).sort((a, b) => b.addedAt - a.addedAt);
  }

  /** Ensure every bundled book exists and its cached stream is repairable. */
  async ensureBuiltInBooks(): Promise<void> {
    const definitions = [
      { id: ACTIONS_BOOK_ID, revision: ACTIONS_BOOK_REVISION, create: createActionsFixture },
      { id: BLUESKY_JETSTREAM_BOOK_ID, revision: BLUESKY_JETSTREAM_BOOK_REVISION, create: createBlueskyJetstreamFixture },
      { id: LLM_CHAT_BOOK_ID, revision: LLM_CHAT_BOOK_REVISION, create: createLlmChatFixture },
    ];
    for (const definition of definitions) {
      const fixture = definition.create();
      const existing = await this.db.getBook(definition.id);
      const stream = await this.db.getStream(definition.id);
      if (!existing || !existing.builtIn || existing.builtInRevision !== definition.revision) {
        await this.db.addBook({ ...fixture.book, addedAt: existing?.addedAt ?? fixture.book.addedAt });
        await this.db.saveStream(definition.id, fixture.stream);
        continue;
      }
      if (!stream) {
        await this.db.saveStream(definition.id, fixture.stream);
        await this.db.updateBook(definition.id, {
          wordCount: fixture.book.wordCount,
          chapterCount: fixture.book.chapterCount,
          parserVersion: fixture.book.parserVersion,
        });
      }
    }
  }

  /** Start a live book and serialize its chunks through persistent storage. */
  async startStreamingBook(
    bookId: string,
    onStream: (stream: import("../epub/types").WordStream) => void,
    onError: (error: Error) => void,
    initialReadPosition = 0,
    formatInput?: unknown,
  ): Promise<() => void> {
    const book = await this.db.getBook(bookId);
    const stream = await this.db.getStream(bookId);
    if (!book || !stream) throw new Error("Live book is missing from the library");
    const format = this.engine.interactiveFormatFor(book.format);
    if (!format) return () => undefined;
    this.activeFormats.set(bookId, format);
    const init = await format.init(
      formatInput ?? (book.format === "bluesky-jetstream" ? { hideSelfLabeledSensitivePosts: true } : {}),
      book.formatState as Record<string, unknown> | undefined,
    );
    let disposed = false;
    let writeQueue = Promise.resolve();
    // Streams cached before engine triggers existed need one bootstrap pull at
    // their current tail so the engine can add its first wake boundary.
    const engineReadPosition = stream.triggers?.length ? initialReadPosition : stream.words.length;
    const stop = format.startStreaming(
      stream.words.length,
      (chunk) => {
        writeQueue = writeQueue.then(async () => {
          if (disposed) return;
          if (chunk.words.length === 0 && !chunk.chapterUpdates?.length && !chunk.interactions?.length && !chunk.presentations?.length && !chunk.triggers?.length) {
            await this.db.updateBook(bookId, { formatState: chunk.state });
            return;
          }
          const updated = await this.appendWords(bookId, chunk.words, {
            chapterUpdates: chunk.chapterUpdates,
            interactions: chunk.interactions,
            blocks: chunk.blocks,
            presentations: chunk.presentations,
            triggers: chunk.triggers,
            isComplete: chunk.isComplete,
            totalWordsExpected: chunk.totalWordsExpected,
            formatState: chunk.state,
          });
          if (!disposed) onStream(updated);
        }).catch((error: unknown) => onError(error instanceof Error ? error : new Error(String(error))));
      },
      onError,
      engineReadPosition,
    );
    if (JSON.stringify(init.initialState) !== JSON.stringify(book.formatState ?? {})) {
      await this.db.updateBook(bookId, { formatState: init.initialState });
    }
    return () => {
      disposed = true;
      stop();
      if (this.activeFormats.get(bookId) === format) this.activeFormats.delete(bookId);
    };
  }

  /** Deliver a durable reader event to the active format session. */
  async handleReaderEngineEvent(bookId: string, event: ReaderEngineEvent): Promise<void> {
    const format = this.activeFormats.get(bookId);
    // Static books may use local interactions with no owning engine.
    if (!format?.handleReaderEvent) {
      if (event.kind === "interaction-response") return;
      throw new Error("Book ingestion engine is not active");
    }
    await format.handleReaderEvent(event);
  }

  /** Import a file: hash → ingest → metadata → persist. Dedupes by hash. */
  async importFile(file: FileInfo, parseHtml?: HtmlDocumentParser): Promise<ImportResult> {
    const extractedTwine = await extractTwinePackage(file, parseHtml);
    if (extractedTwine) {
      return this.importTwineSource(
        extractedTwine.file,
        parseHtml,
        await sha256(file.data),
        extractedTwine.assets,
        extractedTwine.entryPath,
      );
    }
    if (isHtmlFile(file) && detectTwineDocument(new TextDecoder().decode(file.data), parseHtml)) {
      return this.importTwineSource(file, parseHtml);
    }
    assertFileSize(file.data.byteLength);
    const id = await sha256(file.data);

    if (this.engine.parserFor(file)?.format === "epub" && !(await this.db.getSourceFile(id))) {
      // Save first: failures cannot produce an apparently successful import.
      // A retained source without a book is recoverable by retrying this import.
      await this.db.saveSourceFile({ bookId: id, ...file });
    }

    // Dedupe: identical bytes → reuse the existing book (no duplicate tile).
    const existing = await this.db.getBook(id);
    if (existing) {
      const stream = await this.db.getStream(id);
      if (stream) {
        await this.restoreBook(id);
        return { book: { ...existing, removedAt: undefined }, stream, existed: true };
      }
      // Cached stream missing/stale — fall through and re-ingest.
    }

    const stream = await this.engine.ingest(file);
    if (!stream.words.length && !stream.interactions?.length) {
      throw new Error("No readable text found. Try a file with selectable text or paste text instead.");
    }

    // Extract metadata (title/author/cover) via the parser, if available.
    const parser = this.engine.parserFor(file);
    let title = file.name.replace(/\.[^.]+$/, "");
    let author = "Unknown author";
    let cover: Book["cover"];
    if (parser?.getBookInfo) {
      try {
        const info = await parser.getBookInfo(file);
        title = info.title || title;
        author = info.author || author;
        cover = info.cover;
      } catch {
        // Metadata extraction is best-effort; fall back to filename.
      }
    }

    const book: Book = {
      id,
      title,
      author,
      format: parser?.format ?? file.extension,
      addedAt: Date.now(),
      wordCount: stream.meta.totalWords,
      chapterCount: stream.chapterIndex.length,
      parserVersion: PARSER_VERSION,
      cover,
      ingestionWarnings: stream.meta.ingestionWarnings,
    };

    await this.db.addBook(book);
    await this.db.saveStream(id, stream);
    return { book, stream, existed: false };
  }

  /** Import host-acquired bytes through the ordinary parser path and attach catalog provenance. */
  async importForeignFile(file: FileInfo, foreignSource: ForeignProvenance): Promise<ImportResult> {
    const result = await this.importFile(file);
    const book = { ...result.book, foreignSource };
    await this.db.updateBook(book.id, { foreignSource });
    return { ...result, book };
  }

  /** Persist a non-secret interactive catalog item as a reusable library tile. */
  async importForeignInteractive(plan: ForeignInteractivePlan): Promise<ImportResult> {
    if (plan.format !== OPENAI_COMPATIBLE_FORMAT) {
      throw new ForeignLibraryError("unsupported", `Interactive format ${plan.format} is not supported.`);
    }
    if (!plan.publicConfig || typeof plan.publicConfig !== "object" || Array.isArray(plan.publicConfig)) {
      throw new ForeignLibraryError("invalid-request", "The interactive model configuration is invalid.");
    }
    const config = plan.publicConfig as Record<string, unknown>;
    if (Object.keys(config).some((key) => key !== "baseUrl" && key !== "model")
      || typeof config.baseUrl !== "string" || typeof config.model !== "string"
      || !config.model.trim() || config.model.length > 512) {
      throw new ForeignLibraryError("invalid-request", "The interactive model configuration is invalid.");
    }
    const publicConfig = {
      baseUrl: normalizeOpenAIBaseUrl(config.baseUrl),
      model: config.model.trim(),
    };
    const id = `foreign:${plan.provenance.libraryId}:${plan.provenance.itemId}`;
    const existing = await this.db.getBook(id);
    const existingStream = await this.db.getStream(id);
    if (existing && existingStream) {
      await this.restoreBook(id);
      return { book: { ...existing, removedAt: undefined }, stream: existingStream, existed: true };
    }

    const stream = createLlmChatStream();
    const book: Book = {
      id,
      title: plan.suggestedTitle,
      author: plan.suggestedAuthor ?? "OpenRouter",
      format: OPENAI_COMPATIBLE_FORMAT,
      addedAt: existing?.addedAt ?? Date.now(),
      wordCount: stream.meta.totalWords,
      chapterCount: stream.chapterIndex.length,
      parserVersion: PARSER_VERSION,
      formatState: createLlmChatState(),
      interactiveConfig: publicConfig,
      foreignSource: {
        ...plan.provenance,
        acquiredAt: plan.provenance.acquiredAt ?? new Date().toISOString(),
      },
    };
    await this.db.addBook(book);
    await this.db.saveStream(id, stream);
    return { book, stream, existed: false };
  }

  /** SugarCube-only entry point retained for existing library integrations. */
  async importSugarCubeSource(file: FileInfo, parseHtml?: HtmlDocumentParser, sourceHash?: string,
    assets?: TwineArchiveAsset[], entryPath?: string) {
    return this.importTwineSource(file, parseHtml, sourceHash, assets, entryPath, "SugarCube");
  }

  /**
   * Validate and persist a published Twine story without
   * executing it. Runtime startup is deliberately a separate operation.
   */
  async importTwineSource(
    file: FileInfo,
    parseHtml?: HtmlDocumentParser,
    sourceHash?: string,
    assets?: TwineArchiveAsset[],
    entryPath?: string,
    engineFilter?: TwineEngine,
  ): Promise<ImportResult> {
    const id = sourceHash ?? await sha256(file.data);
    const existing = await this.db.getBook(id);
    const existingSource = await this.db.getInteractiveSource(id);
    const existingStream = await this.db.getStream(id);
    if (existing && existingSource && existingStream) {
      if (engineFilter && existingSource.format !== TWINE_FORMATS[engineFilter]) {
        throw new InvalidTwineStoryError(`Choose published ${engineFilter} HTML.`);
      }
      if (entryPath && !existingSource.entryPath) {
        await this.db.saveInteractiveSource({ ...existingSource, entryPath });
      }
      await this.restoreBook(id);
      return { book: { ...existing, removedAt: undefined }, stream: existingStream, existed: true };
    }

    const detected = detectTwineSource({ file, sourceHash: id, parseHtml }, engineFilter);
    if (!detected) throw new InvalidTwineStoryError("Choose a supported published Twine HTML file.");
    const source = { ...detected.source, assets, entryPath };

    const stream: import("../epub/types").WordStream = {
      words: [],
      chapterIndex: [],
      meta: {
        totalWords: 0,
        avgWordLength: 0,
        isDeterministic: false,
        isComplete: false,
        chapterAttribute: "chapterId",
      },
    };
    const book: Book = {
      id,
      title: detected.source.story.title,
      author: "Unknown author",
      format: source.format,
      addedAt: existing?.addedAt ?? Date.now(),
      wordCount: 0,
      chapterCount: 0,
      parserVersion: PARSER_VERSION,
      ingestionWarnings: [detected.warning],
    };

    // Publish the library entry after its source and stream can be reopened.
    await this.db.saveInteractiveSource(source);
    await this.db.saveStream(id, stream);
    await this.db.addBook(book);
    return { book, stream, existed: false };
  }

  async saveStoryTurn(bookId: string, formatState: Record<string, unknown>, expectedRevision: string | null) {
    const state = await this.db.patchReaderState(bookId, { formatState, lastOpenedAt: Date.now() }, expectedRevision);
    if (!state) throw new Error("The story was reset or removed. Reopen it from the library.");
  }

  async storySlots(bookId: string, special?: "auto" | "quick" | "recovery") {
    if (!this.db.storySlots) throw new Error("Story slots unavailable.");
    return this.db.storySlots(bookId, special);
  }
  async writeSlot(slot: import("../db/story-slots").StorySlot, expected: string | null) {
    if (!this.db.writeSlot) throw new Error("Story slots unavailable.");
    return this.db.writeSlot(slot, expected);
  }
  async loadPublishedStorage(bookId: string, sourceHash: string) {
    if (!this.db.loadPublishedStorage) throw new Error("Published storage is unavailable on this backend.");
    return this.db.loadPublishedStorage(bookId, sourceHash);
  }
  async commitPublishedStorage(bookId: string, batch: import("../ingestion/sugarcube/storage-protocol").PublishedCommit) {
    if (!this.db.commitPublishedStorage) throw new Error("Published storage is unavailable on this backend.");
    return this.db.commitPublishedStorage(bookId, batch);
  }
  async getPublishedStorageUsage() {
    if (!this.db.getPublishedStorageUsage) throw new Error("Published storage is unavailable on this backend.");
    return this.db.getPublishedStorageUsage();
  }
  async inspectPublishedRecovery(bookId: string, sourceHash: string) {
    if (!this.db.inspectPublishedRecovery) throw new Error("Published storage is unavailable on this backend.");
    return this.db.inspectPublishedRecovery(bookId, sourceHash);
  }
  async replacePublishedStorage(bookId: string, replacement: import("../db/published-storage").PublishedReplacement) {
    if (!this.db.replacePublishedStorage) throw new Error("Published storage is unavailable on this backend.");
    return this.db.replacePublishedStorage(bookId, replacement);
  }

  /** Load executable source only for the runtime-host layer. */
  async getTwineSource(bookId: string): Promise<StoredTwineSource | null> {
    return this.db.getInteractiveSource(bookId);
  }

  async getSugarCubeSource(bookId: string): Promise<StoredSugarCubeSource | null> {
    const source = await this.getTwineSource(bookId);
    return source?.format === SUGARCUBE_RUNTIME_FORMAT ? { ...source, format: SUGARCUBE_RUNTIME_FORMAT } : null;
  }

  /**
   * Append a batch of new words to a book's stream in the background, updating
   * wordCount, stream cache, and optional formatState in the database.
   */
  async appendWords(
    bookId: string,
    newWords: import("../epub/types").Word[],
    options?: {
      blocks?: import("../presenters/types").SemanticBlock[];
      chapterUpdates?: import("../epub/types").ChapterEntry[];
      interactions?: import("../interactions/types").ReaderInteraction[];
      presentations?: import("../presentation/types").HtmlPresentation[];
      triggers?: import("../engine-events/types").EngineTrigger[];
      isComplete?: boolean;
      totalWordsExpected?: number;
      formatState?: Record<string, unknown>;
    }
  ): Promise<import("../epub/types").WordStream> {
    const updatedStream = await this.db.appendStreamWords(bookId, newWords, options);
    await this.db.updateBook(bookId, {
      wordCount: updatedStream.meta.totalWords,
      chapterCount: updatedStream.chapterIndex.length,
      formatState: options?.formatState,
    });
    return updatedStream;
  }

  async setPresenterSelection(bookId: string, selection: import("../presenters/types").PresenterSelection): Promise<void> {
    await this.db.updateBook(bookId, { presenterSelection: selection });
  }

  /** Open a book by id: load its cached stream (no re-parse). */
  async openBook(bookId: string): Promise<OpenableBook | null> {
    let book = await this.db.getBook(bookId);
    if (!book) return null;
    let stream = await this.db.getStream(bookId);

    // Actions is a tiny bundled fixture. Rehydrate it on open so a stale PWA,
    // hot-reload session, or previously cached stream cannot silently omit new
    // stream fields such as formatting. Reader state is stored separately.
    if (bookId === ACTIONS_BOOK_ID && book.builtIn) {
      const fixture = createActionsFixture(book.addedAt);
      book = fixture.book;
      stream = fixture.stream;
      await this.db.addBook(book);
      await this.db.saveStream(bookId, stream);
    }

    if (!stream) return null;
    return { book, stream };
  }

  /** Get a book's saved reader state (position + settings), if any. */
  async getReaderState(bookId: string): Promise<ReaderState | null> {
    return this.db.getReaderState(bookId);
  }

  async restoreReadingPosition(bookId: string, expected: number | null, position: number) {
    if (!this.db.restoreReadingPosition) throw new Error("Position sync is unavailable on this backend.");
    await this.db.restoreReadingPosition(bookId, expected, position);
  }

  /** Persist reader state (position + settings + lastOpenedAt). */
  async saveReaderState(state: ReaderState): Promise<void> {
    const { bookId, ...patch } = state;
    const merged = await this.db.patchReaderState(bookId, patch);
    if (!merged) await this.db.saveReaderState(state);
  }

  /** Retain all owned records so removal can be undone even after a reload. */
  async trashBook(bookId: string): Promise<void> {
    const book = await this.db.getBook(bookId);
    if (!book) throw new Error("Book not found");
    if (book.builtIn) throw new Error("Built-in books cannot be removed");
    await this.db.updateBook(bookId, { removedAt: Date.now() });
  }

  async getRemovedBooks(): Promise<Book[]> {
    return (await this.db.getBooks()).filter((book) => book.removedAt != null)
      .sort((a, b) => b.removedAt! - a.removedAt!);
  }

  async restoreBook(bookId: string): Promise<void> {
    await this.db.updateBook(bookId, { removedAt: undefined });
  }

  /** Remove a book and all its owned data (stream + state). */
  async removeBook(bookId: string): Promise<void> {
    const book = await this.db.getBook(bookId);
    if (book?.builtIn) throw new Error("Built-in books cannot be removed");
    await this.db.deleteBookCascade(bookId);
  }

  /** Clear only reader progress for a bundled demonstration book. */
  async resetReaderState(bookId: string): Promise<void> {
    const book = await this.db.getBook(bookId);
    if (!book?.builtIn) throw new Error("Only built-in books can be restarted");
    if (bookId === ACTIONS_BOOK_ID) {
      const fixture = createActionsFixture(book.addedAt);
      await this.db.saveStream(bookId, fixture.stream);
      await this.db.updateBook(bookId, {
        wordCount: fixture.book.wordCount,
        chapterCount: fixture.book.chapterCount,
        parserVersion: fixture.book.parserVersion,
        builtInRevision: fixture.book.builtInRevision,
      });
    } else if (bookId === BLUESKY_JETSTREAM_BOOK_ID) {
      const fixture = createBlueskyJetstreamFixture(book.addedAt);
      await this.db.saveStream(bookId, fixture.stream);
      await this.db.updateBook(bookId, {
        wordCount: 0,
        chapterCount: 0,
        formatState: fixture.book.formatState,
      });
    } else if (bookId === LLM_CHAT_BOOK_ID) {
      const fixture = createLlmChatFixture(book.addedAt);
      await this.db.saveStream(bookId, fixture.stream);
      await this.db.updateBook(bookId, {
        wordCount: fixture.book.wordCount,
        chapterCount: fixture.book.chapterCount,
        formatState: fixture.book.formatState,
        builtInRevision: fixture.book.builtInRevision,
      });
    }
    await this.db.deleteReaderState(bookId);
  }
}
