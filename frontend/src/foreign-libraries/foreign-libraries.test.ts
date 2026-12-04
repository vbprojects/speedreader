import { deepStrictEqual, equal, rejects, throws } from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { ForeignImportCoordinator } from "./coordinator";
import { GUTENBERG_LIBRARY_ID, GutenbergForeignLibrary } from "./gutenberg";
import { ARXIV_LIBRARY_ID, ArxivForeignLibrary } from "./arxiv";
import { ForeignLibraryRegistry } from "./registry";
import { filterForeignLibraries, foreignOutputFilters } from "./browser";
import { ConstrainedForeignLibraryHost } from "./transport";
import { manualForeignDownload } from "./manual-download";
import { TWINE_LIBRARY_ID, TwineForeignLibrary } from "./twine";
import { OPENROUTER_LIBRARY_ID, OpenRouterForeignLibrary } from "./openrouter";
import {
  FOREIGN_LIBRARY_API,
  ForeignLibraryError,
  type ForeignLibraryHost,
  type ForeignLibraryManifest,
  type ForeignLibraryPlugin,
  type ForeignResponse,
} from "./types";
import { validateForeignManifest } from "./validation";

const TEST_MANIFEST: ForeignLibraryManifest = {
  apiVersion: FOREIGN_LIBRARY_API,
  id: "test.example.library",
  version: "1.0.0",
  name: "Test Library",
  description: "A test Foreign Library.",
  capabilities: ["catalog.search", "item.resolve", "item.acquire"],
  outputs: [{
    type: "epub",
    label: "EPUB",
    delivery: ["download"],
    mediaTypes: ["application/epub+zip"],
    extensions: ["epub"],
  }],
  permissions: { networkOrigins: ["https://catalog.example"], maxResponseBytes: 32 },
};

function foreignResponse(body: string | Uint8Array, url = "https://www.gutenberg.org/ebooks/search.opds/"): ForeignResponse {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return { status: 200, statusText: "OK", url, headers: { "content-type": "application/atom+xml" }, body: bytes.buffer as ArrayBuffer };
}

test("manifest validation requires namespaced IDs, exact HTTPS origins, and matching API versions", () => {
  equal(validateForeignManifest(TEST_MANIFEST).id, TEST_MANIFEST.id);
  rejects(async () => validateForeignManifest({ ...TEST_MANIFEST, id: "invalid" }), /namespaced/);
  rejects(async () => validateForeignManifest({ ...TEST_MANIFEST, permissions: { networkOrigins: ["https://catalog.example/path"] } }), /exact HTTPS origins/);
  rejects(async () => validateForeignManifest({ ...TEST_MANIFEST, apiVersion: "future" as typeof FOREIGN_LIBRARY_API }), /Unsupported/);
});

test("manifest validation requires unique, usable output declarations", () => {
  equal(validateForeignManifest(TEST_MANIFEST).outputs[0].type, "epub");
  rejects(async () => validateForeignManifest({ ...TEST_MANIFEST, outputs: [] }), /output declarations/);
  rejects(async () => validateForeignManifest({
    ...TEST_MANIFEST,
    outputs: [...TEST_MANIFEST.outputs, { ...TEST_MANIFEST.outputs[0] }],
  }), /output types must be unique/);
  rejects(async () => validateForeignManifest({
    ...TEST_MANIFEST,
    outputs: [{ type: "x-unsafe/type", label: "Unsafe", delivery: ["download"] }],
  }), /output type is invalid/);
});

test("library browser exposes built-in output filters and filters manifest lists", () => {
  const htmlManifest: ForeignLibraryManifest = {
    ...TEST_MANIFEST,
    id: "test.example.html",
    name: "HTML Library",
    outputs: [{ type: "html", label: "HTML", delivery: ["download"], mediaTypes: ["text/html"], extensions: ["html"] }],
  };
  const customManifest: ForeignLibraryManifest = {
    ...TEST_MANIFEST,
    id: "test.example.custom",
    name: "Markdown Library",
    outputs: [{ type: "x-markdown", label: "Markdown", delivery: ["download"], mediaTypes: ["text/markdown"], extensions: ["md"] }],
  };
  const manifests = [TEST_MANIFEST, htmlManifest, customManifest];
  deepStrictEqual(foreignOutputFilters(manifests).map((filter) => filter.label), [
    "EPUB", "HTML", "PDF", "JSON response", "Twine story", "Markdown",
  ]);
  deepStrictEqual(filterForeignLibraries(manifests, "html").map((manifest) => manifest.id), [htmlManifest.id]);
  deepStrictEqual(filterForeignLibraries(manifests, "pdf"), []);
  equal(filterForeignLibraries(manifests, "all").length, 3);
});

test("constrained transport denies undeclared origins, forbidden headers, and oversized bodies", async () => {
  const fetchImpl: typeof fetch = async () => new Response("12345", { status: 200, headers: { "Content-Length": "5" } });
  const host = new ConstrainedForeignLibraryHost(TEST_MANIFEST, fetchImpl);
  await rejects(() => host.request({ url: "https://attacker.example/data" }), /not permitted/);
  await rejects(() => host.request({ url: "https://catalog.example/data", headers: { Cookie: "secret" } }), /cannot set the Cookie header/);
  await rejects(() => host.request({ url: "https://catalog.example/data", maxResponseBytes: 4 }), /exceeds/);
});

test("default transport fetch keeps the browser global as its receiver", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function (this: typeof globalThis) {
    equal(this, globalThis);
    return Promise.resolve(new Response("ok", { status: 200 }));
  } as typeof fetch;
  try {
    const host = new ConstrainedForeignLibraryHost(TEST_MANIFEST);
    const response = await host.request({ url: "https://catalog.example/data" });
    equal(new TextDecoder().decode(response.body), "ok");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("preferred downloads use the configured gateway while retaining the validated source URL", async () => {
  let requestedUrl = "";
  const fetchImpl: typeof fetch = async (input) => {
    requestedUrl = String(input);
    return new Response("epub", {
      status: 200,
      headers: {
        "Content-Length": "4",
        "Content-Type": "application/epub+zip",
        "X-Speedreader-Source-Url": "https://catalog.example/cache/book.epub",
      },
    });
  };
  const host = new ConstrainedForeignLibraryHost(
    TEST_MANIFEST,
    fetchImpl,
    undefined,
    "https://gateway.example/v1/gutenberg",
  );
  const response = await host.request({ url: "https://catalog.example/book.epub", gateway: { route: "gutenberg" } });
  equal(requestedUrl, "https://gateway.example/v1/gutenberg?url=https%3A%2F%2Fcatalog.example%2Fbook.epub");
  equal(response.url, "https://catalog.example/cache/book.epub");
  await host.request({ url: "https://catalog.example/data", gateway: { route: "catalog" } });
  equal(requestedUrl, "https://gateway.example/v1/catalog?url=https%3A%2F%2Fcatalog.example%2Fdata");
});

test("an invalid gateway setting degrades to direct fetch for the manual fallback path", async () => {
  let requestedUrl = "";
  const host = new ConstrainedForeignLibraryHost(TEST_MANIFEST, async (input) => {
    requestedUrl = String(input);
    return new Response("epub", { headers: { "Content-Length": "4" } });
  }, undefined, "javascript:alert(1)");
  await host.request({ url: "https://catalog.example/book.epub", gateway: { route: "gutenberg" } });
  equal(requestedUrl, "https://catalog.example/book.epub");
});

test("Twine acquisition never sends an opaque resolver URL directly", async () => {
  let called = false;
  const host = new ConstrainedForeignLibraryHost(TEST_MANIFEST, async () => {
    called = true;
    return new Response("unexpected");
  });
  await rejects(
    host.request({ url: "https://catalog.example/viewgame?speedreader=archive&id=abcdefgh", gateway: { route: "twine" } }),
    /requires the Foreign Library gateway/u,
  );
  equal(called, false);
});

test("Twine releases can exceed the document ceiling while catalog requests stay bounded", async () => {
  const large = { "Content-Length": String(129 * 1024 * 1024) };
  const host = new ConstrainedForeignLibraryHost(new TwineForeignLibrary().manifest,
    async () => new Response("release", { headers: large }), undefined, "https://gateway.example");
  const url = "https://ifdb.org/viewgame?speedreader=archive&id=ltwvgb2lubkx82yi";
  const response = await host.request({ url, gateway: { route: "twine" } });
  equal(new TextDecoder().decode(response.body), "release");
  await rejects(host.request({ url, gateway: { route: "catalog" } }), /exceeds/);
  await rejects(host.request({ url, gateway: { route: "twine" }, maxResponseBytes: 3 }), /exceeds/);
});

const SEARCH_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>https://www.gutenberg.org/ebooks/1342.opds</id>
    <title>Pride and Prejudice</title>
    <content type="text">Jane Austen</content>
    <link rel="subsection" href="/ebooks/1342.opds" />
  </entry>
</feed>`;

const DETAIL_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/">
  <entry>
    <id>urn:gutenberg:1342:2</id>
    <title>Pride and Prejudice</title>
    <updated>2026-01-01T00:00:00Z</updated>
    <published>1998-06-01T00:00:00Z</published>
    <rights>Public domain in the USA.</rights>
    <author><name>Austen, Jane</name></author>
    <category scheme="http://purl.org/dc/terms/LCSH" term="Love stories" />
    <dcterms:language>en</dcterms:language>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" title="EPUB (no images)" length="1000" href="https://www.gutenberg.org/ebooks/1342.epub.noimages" />
  </entry>
  <entry>
    <id>urn:gutenberg:1342:3</id>
    <title>Pride and Prejudice</title>
    <updated>2026-01-01T00:00:00Z</updated>
    <author><name>Austen, Jane</name></author>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" title="EPUB3 with images" length="2000" href="https://www.gutenberg.org/ebooks/1342.epub3.images" />
  </entry>
</feed>`;

test("Gutenberg plugin searches OPDS, resolves editions, and plans the preferred EPUB", async () => {
  const requests: string[] = [];
  const host: ForeignLibraryHost = {
    async request(request) {
      requests.push(request.url);
      return request.url.includes("search.opds")
        ? foreignResponse(SEARCH_XML, request.url)
        : foreignResponse(DETAIL_XML, request.url);
    },
  };
  const parseXml = (source: string) => new JSDOM(source, { contentType: "application/xml" }).window.document as unknown as Document;
  const session = await new GutenbergForeignLibrary(parseXml).open(host);
  const page = await session.search!({ query: "Pride and Prejudice" });
  equal(page.items.length, 1);
  equal(page.items[0].ref.itemId, "1342");
  const item = await session.resolve(page.items[0].ref);
  equal(item.authors?.[0], "Austen, Jane");
  equal(item.language, "en");
  deepStrictEqual(item.subjects, ["Love stories"]);
  equal(item.offers[0].label, "EPUB3 with images");
  equal(item.offers[0].outputType, "epub");
  const plan = await session.planImport(item.ref, "epub-preferred");
  equal(plan.kind, "download");
  equal(plan.request.url, "https://www.gutenberg.org/ebooks/1342.epub3.images");
  deepStrictEqual(plan.request.gateway, { route: "gutenberg" });
  equal(plan.file.extension, "epub");
  equal(plan.provenance.libraryId, GUTENBERG_LIBRARY_ID);
  const featured = await session.browse!({ pageSize: 10 });
  equal(featured.items[0].title, "Pride and Prejudice");
  equal(new URL(requests[2]).searchParams.get("sort_order"), "downloads");
  equal(requests.length, 3, "resolved catalog details should be cached for acquisition");
});

const IFDB_SEARCH_JSON = JSON.stringify({
  games: [
    { tuid: "ltwvgb2lubkx82yi", title: "Bogeyman", author: "Elizabeth Smyth", devsys: "Twine", link: "https://ifdb.org/viewgame?id=ltwvgb2lubkx82yi", published: { machine: "2018" } },
    { tuid: "parsergame1", title: "Parser Game", author: "Elsewhere", devsys: "Inform 7" },
  ],
});

const IFDB_DETAIL_JSON = JSON.stringify({
  identification: { format: "html" },
  bibliographic: { title: "Bogeyman", author: "Elizabeth Smyth", firstpublished: "2018-01-01" },
  ifdb: {
    tuid: "ltwvgb2lubkx82yi",
    pageversion: 7,
    primaryPlayOnlineUrl: "https://unbox.ifarchive.org/?url=/if-archive/games/twine/Bogeyman.zip&open=index.html",
    downloads: {
      links: [{
        url: "https://ifarchive.org/if-archive/games/twine/Bogeyman.zip",
        playOnlineUrl: "https://unbox.ifarchive.org/?url=/if-archive/games/twine/Bogeyman.zip&open=index.html",
        title: "Bogeyman.zip",
        isGame: true,
        format: "html",
      }],
    },
  },
});

test("Twine adapter lazily resolves one cached IFDB detail and offers automatic archive import", async () => {
  const requests: Array<{ url: string; gateway: unknown }> = [];
  const host: ForeignLibraryHost = {
    async request(request) {
      requests.push({ url: request.url, gateway: request.gateway });
      return foreignResponse(request.url.includes("/viewgame?") ? IFDB_DETAIL_JSON : IFDB_SEARCH_JSON, request.url);
    },
  };
  const registry = new ForeignLibraryRegistry(() => host);
  registry.register(new TwineForeignLibrary());
  const session = await registry.open(TWINE_LIBRARY_ID);
  const featured = await session.browse!({ pageSize: 10 });
  equal(featured.items[0].title, "Open Sorcery");
  equal(requests.length, 0, "opening the featured shelf should not contact IFDB");
  const page = await session.search!({ query: "Bogeyman" });
  equal(page.items.length, 1);
  matchUrl(requests[0].url, "Bogeyman system:Twine");
  deepStrictEqual(requests[0].gateway, { route: "catalog" });
  const item = await session.resolve(page.items[0].ref);
  equal(requests.length, 2);
  deepStrictEqual(requests[1].gateway, { route: "catalog" });
  equal(new URL(requests[1].url).pathname, "/viewgame");
  equal(item.ref.revision, "7");
  equal(item.offers.length, 2);
  equal(item.offers[0].outputType, "twine");
  equal(item.offers[0].extension, "zip");
  const plan = await session.planImport(item.ref, item.offers[0].id);
  equal(plan.kind, "download");
  equal(plan.acquisition, "host");
  deepStrictEqual(plan.request.gateway, { route: "twine" });
  equal(new URL(plan.request.url).searchParams.get("speedreader"), "download");
  equal(new URL(plan.request.url).searchParams.get("offer"), "0");
  equal(plan.file.extension, "zip");
  equal(manualForeignDownload(plan, registry, new ForeignLibraryError("network-unavailable", "offline")), null);
  const manualPlan = await session.planImport(item.ref, "ifdb-source-page");
  if (manualPlan.kind !== "download") throw new Error("Expected a manual download plan");
  equal(manualPlan.acquisition, "manual");
  equal(manualPlan.manualAction, "source-page");
  equal(manualPlan.request.url, "https://ifdb.org/viewgame?id=ltwvgb2lubkx82yi");
  equal(manualForeignDownload(manualPlan, registry)?.action, "source-page");
  throws(() => registry.validatePlan({ ...manualPlan, request: { url: "https://attacker.example/bogeyman.html" } }), /undeclared origin/);
  await session.search!({ query: "bogeyman", pageSize: 10 });
  await session.resolve(item.ref);
  equal(requests.length, 2, "search and detail resolution should each be cached for the session");
});

test("Twine adapter offers IF Archive lookup when IFDB has no supported release", async () => {
  const detail = JSON.stringify({ bibliographic: { title: "Hosted Story" }, ifdb: { tuid: "abcdefgh12345678", pageversion: 1, downloads: { links: [] } } });
  const registry = new ForeignLibraryRegistry(() => ({
    async request(request) { return foreignResponse(detail, request.url); },
  }));
  registry.register(new TwineForeignLibrary());
  const session = await registry.open(TWINE_LIBRARY_ID);
  const item = await session.resolve({ libraryId: TWINE_LIBRARY_ID, itemId: "abcdefgh12345678" });
  deepStrictEqual(item.offers.map((offer) => offer.id), ["ifarchive-fallback", "ifdb-source-page"]);
  const plan = await session.planImport(item.ref, "ifarchive-fallback");
  equal(plan.kind, "download");
  equal(plan.acquisition, "host");
  equal(new URL(plan.request.url).searchParams.get("speedreader"), "archive");
  equal(plan.file.extension, "zip");
});

test("Twine search replaces transport failures with a page-first recovery message", async () => {
  const registry = new ForeignLibraryRegistry(() => ({
    async request() {
      throw new ForeignLibraryError("network-unavailable", "Could not reach https://ifdb.org. (Load failed)", true);
    },
  }));
  registry.register(new TwineForeignLibrary());
  const session = await registry.open(TWINE_LIBRARY_ID);
  await rejects(
    session.search!({ query: "Bogeyman" }),
    (error: unknown) => error instanceof ForeignLibraryError
      && error.code === "network-unavailable"
      && error.message === "Live IFDB search is unavailable. Use Visit source to search IFDB directly."
      && error.retryable,
  );
});

function matchUrl(raw: string, searchFor: string): void {
  equal(new URL(raw).searchParams.get("searchfor"), searchFor);
}

const ARXIV_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <opensearch:totalResults>1</opensearch:totalResults>
  <entry>
    <id>http://arxiv.org/abs/2304.14163v2</id>
    <updated>2024-01-02T00:00:00Z</updated>
    <published>2023-04-27T00:00:00Z</published>
    <title>Answering Uncertain API Queries</title>
    <summary>A research paper about API queries.</summary>
    <author><name>Qing Huang</name></author>
    <category term="cs.SE" />
    <arxiv:license>https://creativecommons.org/licenses/by/4.0/</arxiv:license>
  </entry>
</feed>`;

test("arXiv adapter searches Atom metadata and leaves PDF acquisition to the browser", async () => {
  const requests: Array<{ url: string; gateway: unknown }> = [];
  const host: ForeignLibraryHost = {
    async request(request) {
      requests.push({ url: request.url, gateway: request.gateway });
      return foreignResponse(ARXIV_XML, request.url);
    },
  };
  const parseXml = (source: string) => new JSDOM(source, { contentType: "application/xml" }).window.document as unknown as Document;
  const registry = new ForeignLibraryRegistry(() => host);
  registry.register(new ArxivForeignLibrary(parseXml));
  const session = await registry.open(ARXIV_LIBRARY_ID);
  const page = await session.search!({ query: "API queries", pageSize: 10 });
  equal(page.items.length, 1);
  equal(page.items[0].ref.itemId, "2304.14163v2");
  equal(page.items[0].offers[0].outputType, "pdf");
  deepStrictEqual(requests[0].gateway, { route: "catalog" });
  const requested = new URL(requests[0].url);
  equal(requested.searchParams.get("search_query"), 'all:"API queries"');
  equal(requested.searchParams.get("max_results"), "10");
  const plan = await session.planImport(page.items[0].ref, "pdf");
  equal(plan.kind, "download");
  equal(plan.acquisition, "manual");
  equal(plan.request.url, "https://arxiv.org/pdf/2304.14163v2");
  equal(plan.file.extension, "pdf");
  equal(manualForeignDownload(plan, registry)?.url, "https://arxiv.org/pdf/2304.14163v2");
  await rejects(() => new ForeignImportCoordinator(registry).acquire(plan), /browser file picker/);
  const featured = await session.browse!({ pageSize: 10 });
  equal(featured.items[0].title, "Answering Uncertain API Queries");
  equal(new URL(requests[1].url).searchParams.get("sortBy"), "submittedDate");
  equal(requests.length, 2, "search metadata should be reused for acquisition");
});

const OPENROUTER_JSON = JSON.stringify({
  data: [{
    id: "openai/gpt-test",
    canonical_slug: "openai/gpt-test-20260830",
    name: "OpenAI: GPT Test",
    created: 1788060000,
    description: "A test model for chat and tool use.",
    context_length: 128000,
    architecture: { input_modalities: ["text", "image"], output_modalities: ["text"], tokenizer: "GPT" },
    pricing: { prompt: "0.000001", completion: "0.000004", request: "0" },
    supported_parameters: ["temperature", "tools"],
    reasoning: { mandatory: false },
  }],
  total_count: 1,
  links: { next: "/api/v1/models?limit=1&offset=1&output_modalities=text&sort=most-popular" },
});

test("OpenRouter adapter browses models and creates a credential-free interactive import plan", async () => {
  const requests: string[] = [];
  const host: ForeignLibraryHost = {
    async request(request) {
      requests.push(request.url);
      return foreignResponse(OPENROUTER_JSON, request.url);
    },
  };
  const registry = new ForeignLibraryRegistry(() => host);
  registry.register(new OpenRouterForeignLibrary());
  const session = await registry.open(OPENROUTER_LIBRARY_ID);
  const featured = await session.browse!({ pageSize: 1 });
  equal(featured.items.length, 1);
  equal(featured.items[0].kind, "model");
  equal(featured.items[0].metadata && (featured.items[0].metadata as { contextLength?: number }).contextLength, 128000);
  const featuredUrl = new URL(requests[0]);
  equal(featuredUrl.searchParams.get("sort"), "most-popular");
  equal(featuredUrl.searchParams.get("output_modalities"), "text");

  const searched = await session.search!({ query: "GPT Test", pageSize: 1 });
  equal(searched.items[0].ref.itemId, "openai/gpt-test");
  equal(new URL(requests[1]).searchParams.get("q"), "GPT Test");

  const plan = await session.planImport(searched.items[0].ref, "add-model");
  equal(plan.kind, "interactive");
  if (plan.kind !== "interactive") throw new Error("expected interactive plan");
  deepStrictEqual(plan.publicConfig, { baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-test" });
  deepStrictEqual(plan.credentialBindings, { apiKey: "openrouter-api-key" });
  equal(JSON.stringify(plan).includes("apiKeyValue"), false);
  await rejects(() => session.browse!({ cursor: "https://attacker.example/api/v1/models?limit=1" }), /cursor is invalid/);
});

test("manual download fallback is limited to safe gateway acquisition failures", () => {
  const registry = new ForeignLibraryRegistry(() => ({ request: async () => { throw new Error("unused"); } }));
  registry.register({
    manifest: TEST_MANIFEST,
    async open() { throw new Error("unused"); },
  });
  const plan = {
    kind: "download" as const,
    request: { url: "https://catalog.example/book.epub", gateway: { route: "gutenberg" as const } },
    file: { name: "book.epub", extension: "epub" },
    provenance: { libraryId: TEST_MANIFEST.id, itemId: "book-1" },
  };
  const fallback = manualForeignDownload(plan, registry, new ForeignLibraryError("network-unavailable", "offline"));
  equal(fallback?.url, "https://catalog.example/book.epub");
  throws(() => registry.validatePlan({ ...plan, manualAction: "source-page" }), /require manual acquisition/);
  equal(manualForeignDownload(plan, registry, new Error("parser failed")), null);
  equal(manualForeignDownload({ ...plan, request: { ...plan.request, url: "https://attacker.example/book.epub" } }, registry, new ForeignLibraryError("network-unavailable", "offline")), null);
});

test("registry validates plugin capabilities and coordinator returns parser-ready bytes", async () => {
  const body = new Uint8Array([80, 75, 3, 4]);
  const host: ForeignLibraryHost = { request: async (request) => foreignResponse(body, request.url) };
  const plugin: ForeignLibraryPlugin = {
    manifest: TEST_MANIFEST,
    async open() {
      return {
        search: async () => ({ items: [] }),
        resolve: async (ref) => ({ ref, kind: "book", title: "Fixture", offers: [] }),
        planImport: async () => { throw new Error("unused"); },
        dispose: () => undefined,
      };
    },
  };
  const registry = new ForeignLibraryRegistry(() => host);
  registry.register(plugin);
  const coordinator = new ForeignImportCoordinator(registry);
  const acquired = await coordinator.acquire({
    kind: "download",
    request: { url: "https://catalog.example/book.epub" },
    file: { name: "fixture.epub", extension: "epub", mimeType: "application/epub+zip" },
    provenance: { libraryId: TEST_MANIFEST.id, itemId: "book-1" },
  });
  equal(acquired.file.data.byteLength, 4);
  equal(acquired.file.name, "fixture.epub");
  equal(acquired.provenance.itemId, "book-1");
  equal(typeof acquired.provenance.acquiredAt, "string");
});

test("registry rejects offers outside a plugin's declared outputs", async () => {
  const registry = new ForeignLibraryRegistry(() => ({ request: async (request) => foreignResponse("unused", request.url) }));
  registry.register({
    manifest: TEST_MANIFEST,
    async open() {
      return {
        search: async () => ({ items: [] }),
        resolve: async (ref) => ({
          ref,
          kind: "book",
          title: "Undeclared PDF",
          offers: [{ id: "pdf", label: "PDF", outputType: "pdf", importKind: "download" }],
        }),
        planImport: async () => { throw new Error("unused"); },
        dispose: () => undefined,
      };
    },
  });
  const session = await registry.open(TEST_MANIFEST.id);
  await rejects(() => session.resolve({ libraryId: TEST_MANIFEST.id, itemId: "fixture" }), /undeclared output type/);
});

test("coordinator rejects a download that does not match the plugin checksum", async () => {
  const body = new Uint8Array([80, 75, 3, 4]);
  const registry = new ForeignLibraryRegistry(() => ({ request: async (request) => foreignResponse(body, request.url) }));
  registry.register({
    manifest: TEST_MANIFEST,
    async open() {
      return {
        search: async () => ({ items: [] }),
        resolve: async (ref) => ({ ref, kind: "book", title: "Fixture", offers: [] }),
        planImport: async () => { throw new Error("unused"); },
        dispose: () => undefined,
      };
    },
  });
  const coordinator = new ForeignImportCoordinator(registry);
  await rejects(() => coordinator.acquire({
    kind: "download",
    request: { url: "https://catalog.example/book.epub" },
    file: {
      name: "fixture.epub",
      extension: "epub",
      expectedSha256: "0".repeat(64),
    },
    provenance: { libraryId: TEST_MANIFEST.id, itemId: "book-1" },
  }), /did not match the checksum/);
});
