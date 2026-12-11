import type { Book } from "../db/types";
import { makeSlot, parseSlot, validSlotId } from "../db/story-slots";
import type { LibraryStore } from "../library/store";
import { parseSnapshot } from "../ingestion/sugarcube/storage-protocol";
import { engineForFormat } from "../ingestion/twine-formats";
import type { openVault } from "./crypto";
import { SaveRepository, encode } from "./repository";

export function supportsBook(book: Book) {
  return !!engineForFormat(book.format) || ["epub", "pdf", "txt", "html"].includes(book.format);
}

async function digest(value: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return encode(new Uint8Array(hash));
}

type Baseline = { hash: string; sequence: number };
type RemoteSave = { value: string; sequence: number };
export type ConflictReason = "conflict" | "rollback" | "missing";
export type ConflictChoice = "local" | "cloud" | "both" | "skip";
type ResolveConflict = (reason: ConflictReason, slot?: string) => ConflictChoice | Promise<ConflictChoice>;
const digestPattern = /^[A-Za-z0-9+/]{43}=$/;
const rollbackError = () => new Error("Remote save is older than this device's last sync. Sync blocked to protect local progress.");

function readBaseline(raw: string | null): Baseline | null {
  if (raw === null) return null;
  // Existing devices stored only the digest. Their first versioned sync starts at sequence 1.
  if (digestPattern.test(raw)) return { hash: raw, sequence: 0 };
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value) &&
        "version" in value && value.version === 2 && "hash" in value && typeof value.hash === "string" &&
        digestPattern.test(value.hash) && "sequence" in value && Number.isSafeInteger(value.sequence) &&
        (value.sequence as number) > 0 && Object.keys(value).length === 3) {
      return { hash: value.hash, sequence: value.sequence as number };
    }
  } catch { /* Corrupt local history must not be treated as a fresh device. */ }
  throw new Error("Local Git sync history is invalid. Export your saves before reconnecting.");
}

function readRemote(plain: string): RemoteSave {
  const parsed: unknown = JSON.parse(plain);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "version" in parsed) {
    if (parsed.version !== 2 || !("sequence" in parsed) || !Number.isSafeInteger(parsed.sequence) ||
        (parsed.sequence as number) < 1 || !("value" in parsed) || typeof parsed.value !== "string" ||
        Object.keys(parsed).length !== 3) throw new Error("Unsupported remote save version.");
    return { sequence: parsed.sequence as number, value: parsed.value };
  }
  return { sequence: 0, value: plain };
}

function validateValue(value: string, story: boolean) {
  const parsed: unknown = JSON.parse(value);
  if (story) return parseSnapshot(parsed);
  if (!Number.isSafeInteger(parsed) || (parsed as number) < 0) throw new Error("Invalid remote reading position.");
  return parsed as number;
}

export async function syncBook(repo: SaveRepository, vault: Awaited<ReturnType<typeof openVault>>, library: LibraryStore,
  book: Book, baselines: Pick<Storage, "getItem" | "setItem">,
  resolveConflict: ResolveConflict = () => "skip") {
  if (!supportsBook(book)) throw new Error("This format does not support save sync.");
  const path = await vault.path(book.id);
  // Serialize all tabs before reading the local high-water mark or changing saves.
  // Without an origin-wide lock, a slower tab could apply an older version after
  // another tab accepted a newer one.
  if (!navigator.locks) throw new Error("Git sync requires browser Web Locks to protect save revisions.");
  return navigator.locks.request("speedreader.git-sync." + path, async () => {
    const state = await library.getReaderState(book.id);
    const story = !!engineForFormat(book.format);
    const published = story && state ? await library.inspectPublishedRecovery(book.id, book.id) : null;
    let local: string | null = null;
    if (published) {
      const snapshot = parseSnapshot(published.snapshot);
      if (published.revision || snapshot.local.length || snapshot.session.length) local = JSON.stringify(snapshot);
    } else if (!story && state) {
      local = JSON.stringify(state.position);
    }
    const result = await syncValue(repo, vault, baselines, reason => resolveConflict(reason), path, local, async (raw, both) => {
      const value = validateValue(raw, story);
      if (story) {
        if (both && published) {
          await library.writeSlot(makeSlot(book.id, { passage: "", snapshot: parseSnapshot(published.snapshot) }, "Local progress before sync"), null);
        }
        await library.replacePublishedStorage(book.id, { sourceHash: book.id, expected: published?.revision ?? null,
          initializeMissing: !state, revision: crypto.randomUUID(), snapshot: value as ReturnType<typeof parseSnapshot> });
      } else {
        await library.restoreReadingPosition(book.id, state?.position ?? null, value as number);
      }
    });
    if (!story) return result;
    const indexPath = await vault.path(book.id + ":slots");
    const index = await repo.read(indexPath);
    const ids: unknown = index ? JSON.parse(await vault.open(indexPath, index.bytes)) : [];
    if (!Array.isArray(ids) || !ids.every(validSlotId)) throw new Error("Invalid story slot index.");
    const slots = new Map((await library.storySlots(book.id)).map(slot => [slot.id, slot]));
    const catalog = new Set<string>(ids);
    const outcomes: string[] = [];
    const pending = new Set([...catalog, ...slots.keys()]);
    for (const id of pending) {
      const slot = slots.get(id);
      const slotPath = await vault.path(book.id + ":slot:" + id);
      let label = slot?.name ?? id;
      const outcome = await syncValue(repo, vault, baselines, (reason, raw) => {
        const remote = raw ? parseSlot(JSON.parse(raw), book.id) : undefined;
        if (remote?.deleted) label += " (deleted in cloud)";
        if (slot?.deleted) label += " (deleted locally)";
        return resolveConflict(reason, label);
      },
        slotPath, slot ? JSON.stringify(parseSlot(slot, book.id)) : null, async (raw, both) => {
          const incoming = parseSlot(JSON.parse(raw), book.id);
          if (incoming.id !== id) throw new Error("Mismatched story slot.");
          label = incoming.name;
          if (both && slot && !slot.deleted) {
            const copy = makeSlot(book.id, slot, (slot.name + " (local)").slice(0, 128), slot.notes);
            await library.writeSlot(copy, null);
            slots.set(copy.id, copy);
            pending.add(copy.id);
          }
          await library.writeSlot(incoming, slot?.revision ?? null);
        });
      if (outcome !== "Up to date") outcomes.push(label + " — " + outcome);
      catalog.add(id);
    }
    if (catalog.size > ids.length) {
      await repo.write(indexPath, await vault.seal(indexPath, JSON.stringify([...catalog])), index?.sha);
    }
    return [result, ...outcomes].join(" · ");
  });
}

async function syncValue(repo: SaveRepository, vault: Awaited<ReturnType<typeof openVault>>,
  baselines: Pick<Storage, "getItem" | "setItem">,
  resolveConflict: (reason: ConflictReason, remoteValue?: string) => ConflictChoice | Promise<ConflictChoice>, path: string,
  local: string | null, apply: (value: string, both: boolean) => Promise<void>) {
  const key = "speedreader.git-sync." + path;
  const base = readBaseline(baselines.getItem(key));
  const baseHash = base?.hash ?? null;
  function remember(sequence: number, hash: string) {
    const latest = readBaseline(baselines.getItem(key));
    if (latest && (latest.sequence > sequence || (latest.sequence === sequence && latest.sequence > 0 && latest.hash !== hash))) {
      throw rollbackError();
    }
    baselines.setItem(key, JSON.stringify({ version: 2, sequence, hash }));
  }
  async function upload(value: string, sequence: number, sha?: string) {
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error("Save revision limit reached.");
    const sealed = await vault.seal(path, JSON.stringify({ version: 2, sequence, value }));
    if (sealed.byteLength > 32 * 1024 ** 2) throw new Error("Save exceeds the 32 MiB sync limit.");
    await repo.write(path, sealed, sha);
  }
  const fingerprint = local === null ? null : await digest(local);
  const file = await repo.read(path);
  const remote = file ? readRemote(await vault.open(path, file.bytes)) : null;
  const remoteHash = remote ? await digest(remote.value) : null;
  if (remote && base && (remote.sequence < base.sequence ||
      (remote.sequence === base.sequence && base.sequence > 0 && remoteHash !== base.hash))) {
    if (local === null) throw rollbackError();
    if (await resolveConflict("rollback") !== "local") return "Rollback blocked";
    const sequence = base.sequence + 1;
    await upload(local, sequence, file!.sha);
    remember(sequence, fingerprint!);
    return "Uploaded";
  }
  if (remote === null && local === null) {
    if (base?.sequence) throw new Error("Remote save is missing after a previous sync.");
    return "No save yet";
  }
  if (remote && remote.value === local) {
    if (remote.sequence === 0) {
      await upload(remote.value, 1, file!.sha);
      remember(1, remoteHash!);
      return "Uploaded";
    }
    remember(remote.sequence, remoteHash!);
    return "Up to date";
  }
  let download = local === null || fingerprint === baseHash;
  let both = false;
  if (!(remote && download) && remoteHash !== baseHash) {
    const choice = await resolveConflict(remote ? "conflict" : "missing", remote?.value);
    both = choice === "both";
    if ((choice === "cloud" || both) && remote) download = true;
    else if (choice !== "local") return "Conflict — kept both versions";
  }
  if (remote && download) {
    const sequence = remote.sequence || 1;
    await apply(remote.value, both);
    if (remote.sequence === 0) await upload(remote.value, sequence, file!.sha);
    remember(sequence, remoteHash!);
    return "Downloaded";
  }
  if (local === null) throw new Error("Local save is missing.");
  const sequence = Math.max(base?.sequence ?? 0, remote?.sequence ?? 0) + 1;
  await upload(local, sequence, file?.sha);
  remember(sequence, fingerprint!);
  return "Uploaded";
}
