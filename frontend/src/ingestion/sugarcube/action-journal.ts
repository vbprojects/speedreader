// Stored inside the story's revision-checked published snapshot. Runs contain
// consecutive, non-overlapping action sequences. Only the head is rewritten
// on ordinary appends; equal-sized sealed runs merge on a binary carry.
export const PREFIX = "\u0000speedreader/action-log/v1/";
const RUN_SIZE = 32;
export interface Action {
  source: "reader" | "twine";
  kind: string;
  label: string;
  control?: string;
  value?: string;
  before: string;
  after: string;
  time: number;
}
interface Head { sequence: number; tail: Action[] }
interface JournalStore {
  get(key: string): string | undefined;
  commit(remove: string[], put: [string, string][]): void;
}

function head(get: JournalStore["get"]): Head {
  const raw = get("head");
  if (raw === undefined) return { sequence: 0, tail: [] };
  const h = JSON.parse(raw) as Head;
  if (!Number.isSafeInteger(h.sequence) || h.sequence < 0 || !Array.isArray(h.tail)
      || h.tail.length !== h.sequence % RUN_SIZE) throw new Error("Incomplete story action journal.");
  return h;
}
function run(get: JournalStore["get"], level: number): Action[] {
  const records = JSON.parse(get("run-" + level) ?? "null");
  if (!Array.isArray(records) || records.length !== RUN_SIZE * 2 ** level) throw new Error("Missing story action run.");
  return records;
}

export function appendAction(store: JournalStore, action: Action, checkpoint?: string) {
  const h = head(store.get);
  h.sequence++;
  h.tail.push(action);
  const remove: string[] = [], put: [string, string][] = [];
  if (h.tail.length === RUN_SIZE) {
    let records = h.tail;
    let level = 0;
    let blocks = h.sequence / RUN_SIZE - 1;
    while (blocks % 2 === 1) {
      records = run(store.get, level).concat(records);
      remove.push("run-" + level++);
      blocks = Math.floor(blocks / 2);
    }
    put.push(["run-" + level, JSON.stringify(records)]);
    h.tail = [];
  }
  put.push(["head", JSON.stringify(h)]);
  if (checkpoint) put.push(["native", checkpoint]);
  else remove.push("native"); // Never offer an older checkpoint as the latest action.
  store.commit(remove, put);
}

export function readJournal(entries: [string, string][]) {
  const data = new Map(entries);
  const get = (key: string) => data.get(PREFIX + key);
  const h = head(get);
  const blocks = Math.floor(h.sequence / RUN_SIZE);
  const actions: Action[] = [];
  for (let level = Math.floor(Math.log2(blocks)); level >= 0; level--) {
    if (Math.floor(blocks / 2 ** level) % 2) {
      for (const action of run(get, level)) actions.push(action);
    }
  }
  return { actions: actions.concat(h.tail), checkpoint: get("native") };
}

export interface Runtime {
  State?: { passage?: string; variables?: Record<string, unknown> };
  Config?: { saves?: { isAllowed?(): boolean } };
  Dialog?: { isOpen(): boolean; close(): void };
  Engine?: { show(): void; state?: string; States?: { Init: string } };
  state?: {
    marshal(length?: number): unknown;
    unmarshal(data: unknown): void;
    top: unknown;
    active: { sidx?: number };
    setActiveState(entry: unknown): { title: string };
    display(title: string, link: null, mode: "replace"): void;
  };
  Save?: { disk?: { load(event: { target: { files: Blob[] } }): Promise<unknown> }; base64?: { save(metadata?: object): string; load?(value: string): Promise<unknown> }; serialize?(): string; deserialize?(value: string): unknown };
}
export function nativeCheckpoint(game?: Runtime): string | undefined {
  if (game?.Save?.base64) return game.Save.base64.save();
  // Older engines open their own alert when serialize() is disallowed.
  if (game?.Config?.saves?.isAllowed && !game.Config.saves.isAllowed()) return undefined;
  return game?.Save?.serialize?.();
}
