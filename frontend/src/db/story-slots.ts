import { LIMIT, parseSnapshot, type Snapshot } from "../ingestion/sugarcube/storage-protocol";

export interface Checkpoint {
  snapshot: Snapshot;
  passage: string;
  runtime?: string;
}

export interface StorySlot extends Checkpoint {
  id: string;
  bookId: string;
  revision: string;
  name: string;
  notes: string;
  savedAt: number;
  deleted?: boolean;
}

export function validSlotId(id: string) {
  return typeof id === "string" && /^(quick|recovery|auto-[0-4]|[a-f0-9-]{36})$/.test(id);
}

export function parseCheckpoint(input: Checkpoint): Checkpoint {
  if (typeof input.passage !== "string" || input.passage.length > 4096 ||
      (input.runtime !== undefined && (typeof input.runtime !== "string" || input.runtime.length > LIMIT.wire))) {
    throw new Error("Invalid story checkpoint.");
  }
  return { passage: input.passage, snapshot: parseSnapshot(input.snapshot), runtime: input.runtime };
}

export function parseSlot(input: StorySlot, bookId: string): StorySlot {
  if (!input || input.bookId !== bookId || !validSlotId(input.id) ||
      typeof input.name !== "string" || !input.name.trim() || input.name.length > 128 ||
      typeof input.notes !== "string" || input.notes.length > 2048 ||
      typeof input.revision !== "string" || !input.revision || input.revision.length > 128 ||
      !Number.isSafeInteger(input.savedAt) || input.savedAt < 0 ||
      (input.deleted !== undefined && typeof input.deleted !== "boolean")) {
    throw new Error("Invalid slot or different story version.");
  }
  return { ...parseCheckpoint(input), bookId, id: input.id, revision: input.revision,
    name: input.name, notes: input.notes, savedAt: input.savedAt, deleted: input.deleted };
}

export function makeSlot(bookId: string, checkpoint: Checkpoint, name: string, notes = "", id: string = crypto.randomUUID()): StorySlot {
  return parseSlot({ ...checkpoint, bookId, id, revision: crypto.randomUUID(), name, notes, savedAt: Date.now(), deleted: false }, bookId);
}

export function nextAuto(slots: StorySlot[]) {
  const ring = Array.from({ length: 5 }, (_, index) => "auto-" + index);
  const times = new Map(slots.filter(slot => !slot.deleted).map(slot => [slot.id, slot.savedAt]));
  return ring.sort((left, right) => (times.get(left) ?? -1) - (times.get(right) ?? -1))[0];
}
