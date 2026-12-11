# Speedreader

Speedreader is an offline-first reading system built around one idea: **content should become a stable stream of words before presentation policy is applied to it**.

An EPUB, a PDF, a bundled interactive story, and an open-ended live feed have very different acquisition and resumption rules. Once ingested, however, they can all be navigated, paced, displayed, cached, and resumed through the same format-agnostic contracts.

The application is written in React and TypeScript, runs as a web/PWA application, and can be packaged with Tauri. Its interesting parts are the boundaries between subsystems rather than the platform wrapper.

## Reading and recovery

Use **Read a sample**, **Paste text**, **Import file**, or **Find books** to begin. File imports show an excerpt, approximate reading time at the current WPM, and parser warnings before opening. EPUB, PDF, TXT, and saved webpages produce cached text. Import a published Twine story as HTML or ZIP to play offline. Open the arrow beside **Import file** and choose **Import HTML folder** to load each HTML or HTM file in the selected folder and its subfolders as a separate library title. Cleanup saves a separate static text copy and does not rewrite interactive actions or the original book.

### Twine stories and passage actions

In a published story or its wordstream, open **Save manager**. Enter a name and optional notes, then choose **New save**. Manual slots support overwrite, rename, duplicate, export, and delete. The number of slots depends on available browser storage. Duplicate an automatic checkpoint to keep it as a manual slot.

**Quicksave** replaces the quick slot. **Quickload** restores it. Passage changes rotate through five autosaves. Loading a slot first saves your current session as **Before last load**, then reopens the story with the selected snapshot, including the story’s own storage. Each engine restores through its available save or history APIs. Passage scripts may run again, and transient interface state depends on the story.

Use **Export** and **Import save** to copy individual slots between devices with the same story release. Exported JSON contains readable game data. Git sync encrypts each slot independently, including changes to names, notes, and deletions. For conflicting edits, **Keep both** stores a local copy in a new slot and uses the cloud version for the original. **Skip this slot** leaves the conflict for later.

Speedreader recognizes SugarCube, Harlowe, Chapbook, Snowman, and classic Twine 1 Sugarcane and Jonah publications. Import the published HTML, a ZIP release, or an HTML folder with companion assets. Twine imports have no app-imposed size or file-count limit. Available browser memory and storage determine how large a story you can open. In **Find books**, the **Twine story** filter shows the IFDB catalog.

**Read as wordstream** follows the current passage as the author's engine renders it. At the end of the passage, choose a link or answer a prompt. Open **Actions** at any time to follow a branch, edit a field, toggle an option, or reveal content. The reader supports multiline answers, numeric and range fields, multiple selections, and Harlowe click, hover, and double-click links. Use **Open Twine** for custom widgets or to switch to the published interface mid-passage.

**Play published story** runs the engine shipped with the story in an isolated frame. IndexedDB retains the story's local and session storage under its source hash. Each engine controls which turns and settings it saves. Packaged assets can load offline, and external services still require a connection.

**Story debugger** shows the current story controls and the possible next passages referenced in the selected passage’s source. Select a destination and use **Inspect source** to preview it or **Force enter passage** to skip the outgoing link’s conditions and effects. The destination runs with the current story variables. Custom scripts can compute additional destinations at runtime. SugarCube 2 also supports editing variables and navigating passage history. **Save storage and recovery** exports action history and storage backups. Compatible SugarCube runtimes also offer a native save file.

In the debugger’s **Current screen** section, **Reroll current screen** runs passage code again. Render-time random draws can change, and passage side effects can run again. Engines with only a navigation API re-enter the passage and may add a history turn. SugarCube 2 and compatible Harlowe runtimes also list authored conditions and the variables they reference. Select a check and choose **Render with this branch selected** to force that branch on the current screen, including subsequent rerolls. Choose **Clear forced condition** to render normally again. Leaving the passage releases the override. For example, forcing `$strength > 10` shows the branch even if the stored strength is 3. SugarCube handles nested `if` / `elseif` / `else` branches. Harlowe handles `(if:)` and `(unless:)` checks in the active passage. In the SugarCube variable editor, select an object such as `$player`, choose `money` under **Object properties**, then **Open property**. **Apply value** edits that field in place, and **Parent object** takes you back up.

To force a function’s return value, select its name under **Function calls in this passage**, enter a JSON number, boolean, or quoted string, and choose **Force function result**. For example, select `random.random` and enter `1`. Matching calls in the passage’s SugarCube expressions or Harlowe macros use that result across rerolls. You can combine it with a forced condition, clear it independently, or leave the passage to release it. This changes direct passage calls; functions called internally by external scripts keep their own behavior.



When a story opens a custom dialog or save overlay, the wordstream displays the published interface so you can use its buttons and file picker. Closing it resumes the wordstream. For a SugarCube 2 `.save` file, open **Save storage and recovery** and choose **Import Twine save**. The same import control accepts Chapbook files from stories that include the SaveSystem loader. For other story-specific files, use the author’s load screen.

To move published progress to another Speedreader client, choose **Export this session** or **Export saved data** on the original client. Open the same story release on the destination, choose **Transfer a Speedreader save**, import the JSON backup, and confirm **Replace published saves**. This restores published storage, including native saves. Speedreader’s named slots transfer separately through **Save manager** or Git sync.

**Read with native actions** is available for declarative SugarCube passages. It supports links, variables, `StoryInit`, assignments, conditionals, buttons, textboxes, numberboxes, textareas, and reveals including `linkprepend`. Native mode keeps a separate checkpoint.

Authors can add a passage action with a custom HTML tag, for example `<open-door data-passage="Hall">Enter the hall</open-door>`. The tag's text or `aria-label` supplies the action label. Application extensions can call `registerStoryElement(tag, factory)` from the SugarCube ingestion module to translate their own elements into continue or text-input actions.

Each successful native action commits a versioned checkpoint to IndexedDB before the reader advances. Reopening the book restores the passage, variables, and completed actions within that passage. If a second tab advances the same story, reopen it to load its latest checkpoint.


**Continue reading** opens the last-read book at its saved word and reading mode. Previous/next sentence controls pause playback and respect unresolved actions. Playback also pauses when the app is hidden; progress is saved on pause, seek, return to the library, and backgrounding. Search is remembered on this device.

Removed books remain in **Removed books** with their source and progress until restored or explicitly deleted permanently. Removal is reversible across reloads; clearing browser site data still removes locally stored books. Live sources require a connection for new content, while previously cached text remains readable offline. The PWA precaches the PDF worker as well as the application code.

## Architecture

```mermaid
flowchart LR
    subgraph Sources[Content sources]
        Files[EPUB or PDF bytes]
        Dynamic[Live or interactive source]
    end

    subgraph Ingestion[Ingestion adapters]
        Parser[Parser interface]
        Interactive[InteractiveFormat interface]
        Normalize[Normalization and validation]
    end

    subgraph Canonical[Canonical content model]
        Stream[WordStream]
        Words[Ordered words and metadata]
        Chapters[Chapter index]
        Events[Serializable interaction boundaries]
        Stream --> Words
        Stream --> Chapters
        Stream --> Events
    end

    subgraph Application[Application services]
        Library[LibraryStore]
        Settings[Global and per-book settings]
        Nav[Derived navigation tree]
    end

    subgraph Persistence[Persistence boundary]
        Db[Db interface]
        IndexedDB[(IndexedDB)]
        Db --> IndexedDB
    end

    subgraph Playback[Reader runtime]
        Pacing[Pacing backend]
        Durations[Duration per word]
        Clock[Self-correcting clock]
        Frame[Display frame]
        Reader[SpeedReader UI]
        Pacing --> Durations --> Clock --> Frame --> Reader
    end

    Files --> Parser
    Dynamic --> Interactive
    Parser --> Normalize
    Interactive --> Normalize
    Normalize --> Stream

    Library <--> Stream
    Library <--> Db
    Settings --> Pacing
    Stream --> Pacing
    Stream --> Nav --> Reader
    Events -. gate playback at word boundaries .-> Clock
    Reader -. position and responses .-> Library
```

The arrows describe ownership as much as data flow. Parsers do not choose timing. Pacing models do not parse books. The clock does not understand words. The display does not know whether content came from a file or a network stream.

## The canonical boundary: `WordStream`

`WordStream` is the anti-corruption layer between source formats and the reader. It is deliberately flat and JSON-serializable:

```ts
interface WordStream {
  words: Word[];
  chapterIndex: ChapterEntry[];
  meta: StreamMeta;
  interactions?: ReaderInteraction[];
  presentations?: HtmlPresentation[];
  triggers?: EngineTrigger[];
}

interface Word {
  text: string;
  index: number;
  metadata: Metadata[];
  formatting?: WordFormatting;
}
```

### WordStream node types

A WordStream contains four kinds of ordered reader content. Words consume reading positions; the other node types attach to boundaries between words. A boundary is the number of words already consumed, so boundary `0` is before the first word and boundary `n` is after word `n - 1`.

| Type | Stored as | Consumes a word position | Pauses the reader | Purpose |
|---|---|---:|---:|---|
| **Word** | `words` | Yes | No | The paced text read by the user. Words have stable global indices plus structural metadata and optional light formatting. |
| **Action** | `interactions` | No | Yes, until resolved | A native reader control such as continue, text input, or single choice. Actions receive focus at their boundary, are centered in RSVP mode, and produce a typed response for the owning ingestion engine. |
| **Inert presentation** | `presentations` | No | No | Sanitized display-only HTML such as usernames, separators, headings, or spacing. It cannot receive reader input, execute active content, or affect playback timing. |
| **Engine trigger** | `triggers` | No | No | An invisible signal sent back to the active ingestion engine when forward reading crosses its boundary. Triggers support work such as fetching another live-feed batch or converting the next document page on demand. |

Actions and triggers are intentionally separate. An action represents a decision the reader must make, while a trigger represents passive lifecycle coordination that must never interrupt reading. Inert presentations are visible but have no behavior; engine triggers have behavior but no visible UI.

Flattening does not mean throwing structure away. Each word carries an ordered metadata path, while `chapterIndex` provides named ranges for direct navigation. The navigation tree is derived from metadata order rather than being hard-coded to EPUB concepts such as chapter, section, and paragraph. A new format can therefore define a different hierarchy without changing the reader.

This boundary gives the system several useful properties:

- Parsed streams can be cached and reopened without reparsing source files.
- Static and incrementally growing content use the same reader.
- Presentation experiments can run against real content without invoking a parser.
- Storage, navigation, pacing, and display remain format-agnostic.
- Parser changes can invalidate cached streams explicitly through a parser version.

## Separation of concerns

| Concern | Owns | Intentionally does not own |
|---|---|---|
| Ingestion | File recognition, parsing, normalization, source-specific metadata | Timing, rendering, persistence policy |
| Interactive ingestion | Connection lifecycle, chunking, cursors, source resumption state | Reader controls and display layout |
| Library | Import orchestration, hashing, caching, built-in content, streaming writes | Parser internals and playback timing |
| Database | Books, streams, reader state, atomic storage operations | UI state and format decisions |
| Pacing | Mapping a word plus context to milliseconds | Timers, React rendering, file formats |
| Clock | Advancing through a duration sequence while preserving elapsed playback state | Linguistic difficulty and typography |
| Display | Centering the active word and rendering context | Deciding when the next word appears |
| Interactions | Validated descriptors, responses, and boundary gating | Executing source HTML or arbitrary source behavior |
| Settings | Global defaults and per-book overrides | Persistence of book content |

These boundaries are represented by TypeScript interfaces rather than conventions hidden inside components. Most subsystems can be exercised headlessly.

## Design decisions

### Pacing is policy, not timekeeping

A pacing backend implements a small contract:

```ts
type PacingFn = (word: Word, context: PacingContext) => number;
```

It may be fixed, depend on length, or maintain an online probabilistic model. Its output is only a duration in milliseconds. `PacingEngine` applies that policy across a stream; `SelfCorrectingClock` consumes the resulting durations.

Keeping those responsibilities separate matters. A new linguistic model can be compared against existing models without rewriting playback, while clock behavior can be tested with synthetic durations and no knowledge of language.

The current backends are examples of this policy boundary:

| Backend | Modeling idea |
|---|---|
| Fixed WPM | Constant base duration plus structural pauses |
| Length Bayesian | Online Poisson–Gamma estimate of local word length |
| N-gram Normal | Forgotten character-trigram recurrence surprisal calibrated by an online Normal approximation |
| N-gram Exponential–Gamma | The same recurrence signal calibrated by an Exponential likelihood with a Gamma rate prior |

The probabilistic engines are experiments exposed through the production interface, not claims that pacing has been solved. The experiment runner reports full per-word distributions so priors, forgetting, clipping, and total-time drift can be evaluated rather than tuned by intuition alone.

### Playback time is explicit data

The reader calculates a duration array parallel to the word stream. The clock uses `performance.now()` to preserve time already spent on the current word across pause and resume operations, rather than restarting that word's full delay.

Growing streams append durations without restarting the active word. Seeking changes the word index without coupling navigation to the pacing model. Blocking interactions are expressed as boundaries between consumed words, allowing the clock to stop before crossing a boundary and resume without replaying the previous word.

### The focal point is stable; context is not discarded

RSVP interfaces often replace the entire page with a single flashing token. Speedreader instead keeps surrounding text available while pinning the active word to the exact center of the viewport. The display layer measures the rendered active word and translates the context so the eye's focal point remains stable.

This makes presentation a geometry problem isolated from timing: the renderer selects the current frame, React renders context, and layout correction performs the final centering before paint.

### Interactivity is data

Interactive sources emit versioned, serializable descriptors such as text input, single choice, and continue events. Each descriptor belongs to a word-count boundary. The native reader validates and renders those descriptors; it does not execute source HTML or inherit a source runtime's UI.

Responses are also typed data and can be persisted independently of the content stream. This lets interactive fiction, generated material, and ordinary books share navigation and playback while keeping source behavior outside the display layer.

### Local persistence is a replaceable adapter

`LibraryStore` depends on an asynchronous `Db` interface. IndexedDB is the current adapter, not the architecture itself. Books, cached streams, and reader state are separate records with different lifecycles.

Imported files use a SHA-256 content hash as deterministic identity. Opening a book rehydrates its cached `WordStream`; it does not repeat ingestion. Position writes are debounced, flushed when the page becomes hidden, and serialized so an older asynchronous transaction cannot overwrite a newer position.

Global settings live separately from per-book overrides. On open, the reader merges them into an effective configuration without copying global policy into every saved book.

### Static and live sources converge

Batch parsers return a complete `WordStream`. `InteractiveFormat` implementations emit `StreamChunk` values with new words, local interaction boundaries, chapter updates, completion state, and an opaque source-specific state snapshot.

Appending a chunk is a normalization step: indices become global, local boundaries are offset, duplicate interaction IDs are rejected, navigation ranges are updated, and stream statistics are recomputed. Downstream components see a growing `WordStream`, not a special live-reader mode.

## Extending the system

### Add a content format

Implement `Parser` for deterministic file ingestion or `InteractiveFormat` for a stateful source. Emit normalized words and structural metadata; do not add source-specific logic to the reader.

### Add a pacing model

Implement `PacingFn`, wrap it as a named `PacingBackend`, and register it in the pacing registry. The existing experiment harness can compare its duration distribution before it is made selectable in Settings.

### Add a storage backend

Implement `Db`. Library and reader coordination should not require changes.

### Add an interaction kind

Extend the versioned descriptor and response unions, validate the new shape, and add a native renderer. Source formats should continue to emit data rather than UI code.

## Repository map

```text
experiments/                 Design notes and architectural investigations
frontend/
  experiments/              Headless integration and pacing experiments
  src/
    db/                      Storage contracts and IndexedDB adapter
    display/                 Clock, frame construction, focal layout
    ingestion/               Parsers, live formats, stream normalization
    interactions/            Serializable actions, validation, native UI
    library/                 Import/cache/resume orchestration
    navigation/              Metadata-derived navigation
    pacing/                  Timing policies and probabilistic models
    reader/                  Reader composition
    settings/                Global and per-book configuration
  src-tauri/                 Native packaging shell
```

`ReaderApp` is the composition root. It creates concrete adapters, coordinates the open reader session, and connects persistence to React state. Domain logic lives below it rather than accumulating in the root component.

## Development

Requirements:

- Node.js 22.14 or newer
- npm 9 or newer
- Rust and the platform-specific Tauri prerequisites only when building the native shell

```bash
npm --prefix frontend install
npm run dev
```

The development server runs at `http://localhost:1420`.

Run these commands from the repository root. You can also run `npm install` and
`npm run dev` inside `frontend/`. The optional catalog gateway does not need to
run for the local reader or Kokoro voice downloads.

If startup reports that port 1420 is already in use, open the existing server at
that address or stop its terminal with Ctrl+C before starting another instance.
For a remote IDE, forward port 1420 and open its forwarded URL.

To choose another port, pass Vite options after `--`:

```bash
npm run dev -- --port 5250
```

The normal verification path is:

```bash
cd frontend
npm run check
```

This runs linting, TypeScript validation, the Node test suite, and a production Vite/PWA build.

Useful focused commands:

```bash
npm test
npm run test:watch
npm run typecheck
npm run experiment:surprisal
npm run tauri dev
```

The web production bundle is written to `frontend/dist/`.

## Experiments and design history

The repository keeps design work close to the implementation:

- [`experiments/`](./experiments/) contains questions, notation, and findings that are not yet settled product behavior.
- [`frontend/experiments/`](./frontend/experiments/) contains executable probes over real and synthetic streams.
- [`plan.md`](./plan.md) records the broader implementation plan and open architectural questions.
- [`ChangeLog.md`](./ChangeLog.md) records behavior that has landed.

That distinction is intentional: an experiment may use the production contracts without being presented as a finished or validated model.
