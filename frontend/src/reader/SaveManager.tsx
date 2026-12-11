import { useEffect, useRef, useState } from "react";
import { makeSlot, nextAuto, parseSlot, type Checkpoint, type StorySlot } from "../db/story-slots";
import type { LibraryStore } from "../library/store";
import { RECOVERY_LIMIT, readRecoveryDocument, snapshotForReplacement } from "./storage-recovery";

interface Props {
  library: LibraryStore;
  bookId: string;
  turn?: number | string;
  disabled: boolean;
  capture(): Promise<Checkpoint>;
  load(slot: StorySlot): Promise<void>;
}

function exportSlot(slot: StorySlot) {
  const blob = new Blob([JSON.stringify({ kind: "speedreader-story-slot", version: 1, slot })], { type: "application/json" });
  if (blob.size > RECOVERY_LIMIT.fileBytes) throw new Error("Slot exceeds the 64 MiB export limit.");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = slot.name + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function SaveManager({ library, bookId, turn, disabled, capture, load }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [slots, setSlots] = useState<StorySlot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<StorySlot>();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [open, setOpen] = useState(false);
  const previous = useRef<Props["turn"]>(undefined);
  const queue = useRef(Promise.resolve());

  function run(action: () => Promise<void>, automatic = false) {
    if (!automatic) setBusy(true);
    queue.current = queue.current.then(async () => {
      if (!dialog.current) return;
      if (!automatic) setError("");
      try {
        await action();
        if (dialog.current?.open) setSlots((await library.storySlots(bookId)).filter(slot => !slot.deleted)
          .sort((left, right) => right.savedAt - left.savedAt));
      } catch (reason) {
        setError((automatic ? "Autosave failed. " : "") + String(reason));
      } finally { if (!automatic) setBusy(false); }
    });
  }

  async function saveSpecial(kind: "auto" | "quick" | "recovery") {
    const checkpoint = await capture();
    const all = await library.storySlots(bookId, kind);
    const id = kind === "auto" ? nextAuto(all) : kind;
    const label = { auto: "Autosave", quick: "Quicksave", recovery: "Before last load" }[kind];
    await library.writeSlot(makeSlot(bookId, checkpoint, label, "", id), all.find(slot => slot.id === id)?.revision ?? null);
  }

  useEffect(() => {
    if (turn === undefined || disabled) return;
    if (turn === previous.current) return;
    if (previous.current === undefined) {
      previous.current = turn;
      return;
    }
    const timer = window.setTimeout(() => {
      previous.current = turn;
      run(() => saveSpecial("auto"), true);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [turn, disabled]);

  async function restore(slot: StorySlot) {
    await saveSpecial("recovery");
    await load(slot);
  }

  function edit(slot?: StorySlot) {
    setEditing(slot);
    setName(slot?.name ?? "");
    setNotes(slot?.notes ?? "");
  }

  async function importSlot(file: File) {
    if (file.size > RECOVERY_LIMIT.fileBytes) throw new Error("Select a save up to 64 MiB.");
    const data = JSON.parse(await file.text());
    const source = data?.kind === "speedreader-story-slot" && data.version === 1
      ? parseSlot(data.slot, bookId)
      : { name: file.name.slice(0, 128), notes: "", passage: "", snapshot: snapshotForReplacement(readRecoveryDocument(data, bookId)) };
    await library.writeSlot(makeSlot(bookId, source, source.name, source.notes), null);
  }

  return <>
    <button disabled={disabled} aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      setOpen(true);
      run(async () => {});
    }}>Save manager</button>
    {!open && error && <span role="alert">{error}</span>}
    <dialog className="story-slots story-glass" ref={dialog} aria-label="Save manager" onClose={() => {
      setOpen(false);
      setSlots([]);
      edit();
    }}>
      <div className="story-buttons"><h2>Save manager</h2>
        <button onClick={() => dialog.current?.close()}>Close</button></div>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={disabled || busy}>
        <div className="story-buttons">
          <button onClick={() => run(() => saveSpecial("quick"))}>Quicksave</button>
          <button disabled={!slots.some(slot => slot.id === "quick")}
            onClick={() => run(() => restore(slots.find(slot => slot.id === "quick")!))}>Quickload</button>
          <label>Import save <input type="file" accept=".json" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) run(() => importSlot(file));
          }} /></label>
        </div>
        <form className="story-buttons" onSubmit={event => {
          event.preventDefault();
          run(async () => {
            if (editing) await library.writeSlot({ ...editing, name: name.trim(), notes, revision: crypto.randomUUID() }, editing.revision);
            else await library.writeSlot(makeSlot(bookId, await capture(), name.trim(), notes), null);
            edit();
          });
        }}>
          <input required maxLength={128} placeholder="Slot name" aria-label="Slot name" value={name} onChange={event => setName(event.target.value)} />
          <input maxLength={2048} placeholder="Notes (optional)" aria-label="Notes" value={notes} onChange={event => setNotes(event.target.value)} />
          <button disabled={!name.trim()} className="story-primary">{editing ? "Update details" : "New save"}</button>
          {editing && <button type="button" onClick={() => edit()}>Cancel</button>}
        </form>
        {slots.map(slot => <article key={slot.id}>
          <strong>{slot.name}</strong> <span className="story-note">{slot.passage} · {new Date(slot.savedAt).toLocaleString()}</span>
          {slot.notes && <p>{slot.notes}</p>}
          <div className="story-buttons">
            <button onClick={() => run(() => restore(slot))}>Load</button>
            {slot.id.length === 36 && <>
              <button onClick={() => {
                if (confirm("Overwrite “" + slot.name + "” with your current progress?")) run(async () =>
                  library.writeSlot(makeSlot(bookId, await capture(), slot.name, slot.notes, slot.id), slot.revision));
              }}>Overwrite</button>
              <button onClick={() => { edit(slot); dialog.current?.querySelector<HTMLInputElement>("form input")?.focus(); }}>Rename</button>
            </>}
            <button onClick={() => run(() => library.writeSlot(makeSlot(bookId, slot, (slot.name + " copy").slice(0, 128), slot.notes), null))}>Duplicate</button>
            <button onClick={() => run(async () => exportSlot(slot))}>Export</button>
            <button onClick={() => {
              if (confirm("Delete “" + slot.name + "” from this device and on next sync?")) run(async () => {
                await library.writeSlot({ ...makeSlot(bookId, { passage: "", snapshot: { local: [], session: [] } }, slot.name, "", slot.id), deleted: true }, slot.revision);
                if (editing?.id === slot.id) edit();
              });
            }}>Delete</button>
          </div>
        </article>)}
      </fieldset>
    </dialog>
  </>;
}
