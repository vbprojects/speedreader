// Contents APIs avoid cloning a dedicated save repository and its history.
export function repositoryUrl(input: string) {
  const url = new URL(input.trim());
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) throw new Error("Use an HTTPS repository URL, or HTTP on loopback.");
  const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^\/[\w.-]+\/[\w.-]+$/.test(path)) throw new Error("Enter the repository URL ending in /owner/repo.");
  return url.origin + path;
}

export function encode(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decode(text: string) {
  return Uint8Array.from(atob(text), char => char.charCodeAt(0));
}

export class SaveRepository {
  private api: string;
  private github: boolean;
  private readonly address: string;
  constructor(url: string, private requestKey: (address: string) => Promise<string>) {
    this.address = repositoryUrl(url);
    const repo = new URL(this.address);
    this.github = repo.origin === "https://github.com";
    this.api = (this.github ? "https://api.github.com" : repo.origin + "/api/v1") + "/repos" + repo.pathname;
  }
  private async request(path: string, method = "GET", body?: object) {
    const response = await fetch(this.api + path, {
      signal: AbortSignal.timeout(60_000),
      method, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { Authorization: (this.github ? "Bearer " : "token ") + await this.requestKey(this.address),
        ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    });
    if (response.status === 404 && method === "GET" && path.startsWith("/contents/")) return null;
    if (!response.ok) throw new Error(`Git host returned HTTP ${response.status}. Check access or retry after concurrent changes.`);
    return response.json();
  }
  async verify() {
    const repo = await this.request("");
    if (repo.private !== true) throw new Error("Select a private saves repository.");
  }
  async read(path: string): Promise<{ sha: string; bytes: Uint8Array<ArrayBuffer> } | null> {
    const file = await this.request("/contents/" + path);
    if (!file) return null;
    if (file.type !== "file" || !/^[0-9a-f]{40,64}$/.test(file.sha) || file.size > 32 * 1024 ** 2) throw new Error("Unsupported save file.");
    const blob = file.encoding === "base64" ? file : await this.request("/git/blobs/" + file.sha);
    if (blob.encoding !== "base64" || typeof blob.content !== "string" || blob.content.length > 48 * 1024 ** 2) throw new Error("Invalid Git blob.");
    return { sha: file.sha, bytes: decode(blob.content) };
  }
  async write(path: string, bytes: Uint8Array, sha?: string): Promise<string> {
    const result = await this.request("/contents/" + path, this.github || sha ? "PUT" : "POST",
      { message: "Sync encrypted save", content: encode(bytes), sha });
    if (!result.content?.sha) throw new Error("Git host did not confirm the revision. Retry sync.");
    return result.content.sha;
  }
}
