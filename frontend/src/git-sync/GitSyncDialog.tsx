import { useEffect, useRef, useState } from "react";
import type { CredentialVault } from "../ingestion/openai-compatible/credential-vault";
import type { LibraryStore } from "../library/store";
import type { Book } from "../db/types";
import { engineForFormat } from "../ingestion/twine-formats";
import { repositoryUrl, SaveRepository } from "./repository";
import { openVault } from "./crypto";
import { supportsBook, syncBook, type ConflictChoice, type ConflictReason } from "./sync";

const credentialId = "git-sync:repository";

export function GitSyncDialog({ books, library, credentials, onClose, refresh }: {
  books: Book[]; library: LibraryStore; credentials: CredentialVault; onClose: () => void; refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState("");
  const [saved, setSaved] = useState("");
  const tokenInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [conflict, setConflict] = useState<{
    title: string; story: boolean; slot?: string; reason: ConflictReason; choose: (choice: ConflictChoice) => void;
  } | null>(null);
  const session = useRef<Awaited<ReturnType<CredentialVault["openSession"]>> | null>(null);
  const pending = useRef<((choice: ConflictChoice) => void) | null>(null);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    credentials.metadata(credentialId).then(record => {
      if (active && record) { setSaved(record.baseUrl); setUrl(record.baseUrl); }
    }).catch(() => { if (active) setMessage("Could not read the saved credential."); })
      .finally(() => { if (active) setBusy(false); });
    return () => {
      active = false;
      session.current?.close();
      pending.current?.("skip");
    };
  }, [credentials]);

  async function sync() {
    if (busy) return;
    setBusy(true); setMessage(""); setResults([]);
    try {
      const address = repositoryUrl(url);
      session.current = await credentials.openSession(credentialId, address, {
        token: tokenInput.current?.value.trim(), passphrase: password,
      });
      if (!dialog.current) return;
      setSaved(address);
      if (tokenInput.current) tokenInput.current.value = "";
      const repo = new SaveRepository(address, session.current.requestKey);
      const vault = await openVault(repo, password);
      for (const book of books.filter(supportsBook)) {
        const result = await syncBook(repo, vault, library, book, localStorage, (reason, slot) =>
          new Promise<ConflictChoice>(resolve => {
            if (!dialog.current) return resolve("skip");
            pending.current = resolve;
            setConflict({ title: book.title, story: !!engineForFormat(book.format), slot, reason, choose: choice => {
              pending.current = null;
              setConflict(null);
              resolve(choice);
            } });
          }));
        setResults(previous => [...previous, book.title + " — " + result]);
      }
      setMessage("Sync finished.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Git sync failed."); }
    finally {
      session.current?.close();
      session.current = null;
      try { await refresh(); } finally { setBusy(false); }
    }
  }

  return <dialog ref={dialog} aria-labelledby="git-sync-title" onCancel={e => { if (busy) e.preventDefault(); else onClose(); }}>
    <form onSubmit={e => { e.preventDefault(); void sync(); }}>
      <h2 id="git-sync-title">Sync saves with Git</h2>
      <p>Sync reading positions and published Twine saves for books imported on this device.</p>
      <p>Use a dedicated GitHub or Gitea repo. Grant this device read/write access to that repo only.</p>
      <fieldset disabled={busy}>
        <p><label>Private repository URL <input type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="https://github.com/owner/saves" /></label></p>
        <p><label>Repository access token <input type="password" autoComplete="off" ref={tokenInput} required={!saved || url !== saved}
          placeholder={saved && url === saved ? "Saved on this device" : ""} /></label></p>
        <p><label>Vault passphrase <input type="password" autoComplete="off" required minLength={12} maxLength={1024} value={password} onChange={e => setPassword(e.target.value)} /></label></p>
        <p>Use the same passphrase on each device. It encrypts the repository saves. A device passkey protects the saved access token. Lost passphrases cannot be reset.</p>
        <button type="submit">Sync now</button>{" "}
        {saved && <button type="button" onClick={async () => {
          setBusy(true);
          try { await credentials.delete(credentialId); setSaved(""); if (tokenInput.current) tokenInput.current.value = ""; setPassword(""); setMessage("Device token forgotten."); }
          catch { setMessage("Could not remove the saved token."); }
          finally { setBusy(false); }
        }}>Forget device token</button>}{" "}
        <button type="button" onClick={onClose}>Close</button>
      </fieldset>
      {conflict && <fieldset>
        <legend>Save conflict for “{conflict.title}” {conflict.slot && " · " + conflict.slot}</legend>
        <p role="alert">{conflict.reason === "rollback"
          ? "The cloud revision failed the rollback check. Upload this device’s save as a new revision or skip this book."
          : conflict.reason === "missing"
            ? "The cloud save is missing. Upload this device’s save or skip this book."
            : "Using the cloud save replaces this device’s progress. Using the local save uploads it as a new cloud revision."}</p>
        {conflict.reason === "conflict" && <button type="button" onClick={() => conflict.choose("cloud")}>Use cloud save</button>}{" "}
        <button type="button" onClick={() => conflict.choose("local")}>Use local save</button>{" "}
        {conflict.story && conflict.reason === "conflict" && <button type="button" onClick={() => conflict.choose("both")}>Keep both</button>}{" "}
        <button type="button" onClick={() => conflict.choose("skip")}>{conflict.slot ? "Skip this slot" : "Skip this save"}</button>
      </fieldset>}
      <p role="status">{busy ? conflict ? "" : "Working…" : message}</p>
      <ul>{results.map((line, i) => <li key={i}>{line}</li>)}</ul>
    </form>
  </dialog>;
}
