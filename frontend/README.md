# Speedreader frontend

The architectural overview, subsystem boundaries, and extension guidance live in the repository-level [README](../README.md).

This directory contains the React/Vite/PWA application and the optional Tauri shell.

Requires Node.js 22.14 or newer. Run these commands from `frontend/`:

```bash
npm install
npm run dev
```

The development server runs at `http://localhost:1420`.

Run the complete verification path with:

```bash
npm run check
```

Focused workflows:

```bash
npm test
npm run test:watch
npm run typecheck
npm run experiment:surprisal
npm run tauri dev
```

### Encrypted Git save sync

From the library choose **Sync saves**. Enter an initialized private repository URL,
a device token, and a vault passphrase of at least 12 characters. Use **Sync now**
on each device. Import the same book or published Twine package on each device
first. The reader matches source bytes, so renaming a single-file book is fine.

GitHub.com uses a fine-grained token with the saves repo selected and Contents
read/write. Gitea uses its Contents API at the host root and must allow the PWA
origin through CORS (GET, POST, PUT and Authorization/Content-Type). Gitea token
scopes and repository restrictions depend on the host. Use a dedicated identity
with write access only to the saves repo when per-repo tokens are unavailable.
The browser accepts HTTPS plus HTTP on loopback. One repo connection is remembered
per browser profile. **Forget device token** removes the local credential.
Revoke the token at the host to invalidate other copies.

Speedreader encrypts device tokens and remembered LLM API keys in IndexedDB using a PRF-capable passkey. Its private signing key stays with the authenticator. Use HTTPS or localhost. To move an existing credential, unlock it once with its old passphrase and create a passkey. Keep access to your passkey provider or re-enter the token or API key. The repository passphrase still unlocks the separate repository encryption key.
Opening an LLM chat requires passkey verification. The open chat holds a non-exportable decryption key and decrypts the bearer token for each request. Returning to the library releases the chat unlock. Each authenticated Git request still requires a fresh PRF operation. With Remember turned off, the LLM connection keeps only an encrypted session record. During enrollment and when constructing the provider's Authorization header, the browser handles the raw token. Browser debugging tools can inspect it. Keeping provider credentials entirely outside the browser requires a trusted backend.
The repo contains a versioned vault header and authenticated, encrypted snapshots
with keyed filenames. Keep the passphrase independently. Resetting a Git login
cannot recover the vault. Hosts can still see commit times, sizes and authors.
A token holder can modify repo contents within their permissions.
Each device remembers the newest encrypted save revision it has accepted. If a
repository writer restores an older blob from Git history, sync blocks the
download and offers to upload this device's current save as a new revision.
Sync requires browser Web Locks to serialize revisions across open tabs.
Existing unversioned saves are upgraded on the next successful sync. Update all
devices before syncing again; older app versions cannot read versioned saves.
Freshness protection requires the device's local sync history, so a newly
configured or cleared browser profile cannot identify an older remote revision.

This iteration syncs positions for EPUB, PDF, text and HTML and the published
Twine runtime's local/session save storage. Both devices retain their own books.
A manual sync commits changed snapshots individually. Completed books in a
partially failed sync can be retried without extra commits. If two versions
diverge, cancel to leave both intact or upload the local copy and retain the
previous remote copy in Git history.

#### Try with a disposable local Git host

With Gitea on PATH, run from the frontend directory:

```sh
python3 experiments/local-save-host.py
```

The fixture prints a private repository URL and the path to a device token file.
It binds to loopback, uses a temporary SQLite database, and removes its test
repository when stopped with Ctrl-C. Use `--gitea /path/to/gitea` or
`--port 31750` if needed. Run the PWA on localhost or 127.0.0.1 port 5173.
For a production-build test run `npm run build` and
`python3 -m http.server 5173 --bind 127.0.0.1 --directory dist`.
Open two separate browser profiles to simulate independent devices.

With Python Playwright and Chromium installed, exercise two independent browser
profiles against a fresh disposable repo and a running production build:

```sh
python3 experiments/git-save-sync-browser.py --repo http://127.0.0.1:31749/syncuser/saves --token-file /path/printed/by/host/device-token
```

The test creates a vault with a random passphrase. For repeat runs against the
same disposable repo, supply the same `--passphrase-file` from the first run.
