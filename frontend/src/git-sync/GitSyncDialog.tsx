import { useEffect, useRef, useState } from "react";
import { requestKeyFrom, type CredentialVault } from "../ingestion/openai-compatible/credential-vault";
import type { LibraryStore } from "../library/store";
import type { Book } from "../db/types";
import { repositoryUrl, SaveRepository } from "./repository";
import { openVault } from "./crypto";
import { supportsBook, syncBook } from "./sync";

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
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    credentials.metadata(credentialId).then(record => {
      if (active && record) { setSaved(record.baseUrl); setUrl(record.baseUrl); }
    }).catch(() => { if (active) setMessage("Could not read the saved credential."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [credentials]);

  async function sync() {
    setBusy(true); setMessage(""); setResults([]);
    try {
      const address = repositoryUrl(url);
      if (tokenInput.current?.value.trim()) {
        await credentials.save(credentialId, { baseUrl: address, apiKey: tokenInput.current.value.trim() });
        setSaved(address); if (tokenInput.current) tokenInput.current.value = "";
      } else if ((await credentials.metadata(credentialId))?.legacy) {
        await credentials.unlock(credentialId, password);
      }
      const repo = new SaveRepository(address, requestKeyFrom(credentials, credentialId));
      const vault = await openVault(repo, password);
      for (const book of books.filter(supportsBook)) {
        const result = await syncBook(repo, vault, library, book, localStorage, reason =>
          window.confirm(reason === "rollback"
            ? `The repository save for “${book.title}” is older than this device’s last sync. Upload this device’s current save as a new revision? Cancel to protect the local save.`
            : `“${book.title}” has conflicting versions. Upload this device’s save? The previous remote save stays in Git history. Cancel to keep both as they are.`));
        setResults(previous => [...previous, book.title + " — " + result]);
      }
      setMessage("Sync finished.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Git sync failed."); }
    finally { await refresh(); setBusy(false); }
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
      <p role="status">{busy ? "Working…" : message}</p>
      <ul>{results.map((line, i) => <li key={i}>{line}</li>)}</ul>
    </form>
  </dialog>;
}
