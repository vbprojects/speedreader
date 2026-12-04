import { useEffect, useRef, useState } from "react";
import { TextInputInteraction } from "../interactions/TextInputInteraction";
import type { InteractionResponse } from "../interactions/types";
import type { PassageSnapshot } from "../ingestion/sugarcube/story-actions";
import type { Theme } from "../settings/types";

/** Immediate access also lets a player take a branch without filling optional fields. */
export function StoryActionMenu({ passage, theme, submit, close }: {
  passage: PassageSnapshot; theme: Theme; submit: (response: InteractionResponse) => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string>();
  const field = passage.controls.find(control => control.id === editing && control.value !== undefined);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (editing) dialog.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }, [editing]);
  async function act(response: InteractionResponse) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { await submit(response); setEditing(undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { lock.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className="story-debugger story-tools story-glass" aria-labelledby="passage-actions"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="passage-actions">Passage actions</h2><button onClick={close}>Close</button></header>
    {field ? <>
      <TextInputInteraction inline key={field.id} theme={theme} busy={busy}
        interaction={{ schemaVersion: 1, kind: "text-input", boundary: 0, id: field.id, label: field.label,
          field: field.field, defaultValue: field.value, submitLabel: "Apply" }}
        onSubmit={act} />
      <button disabled={busy} onClick={() => { setEditing(undefined); setError(""); }}>Back to actions</button>
    </> : <div className="story-action-list">{passage.controls.map(control =>
      <button key={control.id} disabled={busy} onClick={() => {
        if (control.value !== undefined) { setEditing(control.id); setError(""); }
        else void act({ schemaVersion: 1, kind: "continue", interactionId: control.id });
      }}>{control.label}</button>
    )}</div>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
