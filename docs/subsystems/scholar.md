# Scholar service

English | [中文](scholar.zh.md)

The scholar subsystem (`ctx.scholar`, provided by [`@moonweaveai/dsh-experimental-scholar`](../../packages/experimental/scholar/README.md)) is a polite-pool client for ten scholarly metadata sources with per-source rate limits and a durable response cache. It returns one normalized record shape for every source and applies a publication cutoff for as-of campaigns. The same operations are served over MCP stdio by `lib/mcp-server.js` for environments that hold no Host services. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the service.

<a id="sources-and-operations"></a>
## Sources and operations

| Source id | Search | Lookup identifier | Other |
|---|---|---|---|
| `openalex` | `GET /works` | work id such as `W2741809807`, or a DOI | |
| `semantic-scholar` | Graph API `paper/search` | 40-character paper id, or `DOI:`, `ARXIV:`, `PMID:`, `PMCID:`, `CorpusId:`, `MAG:`, `ACL:` followed by the id | |
| `crossref` | `GET /works` | DOI | |
| `arxiv` | Atom API on `export.arxiv.org` | arXiv id with an optional version | `arxivSource` downloads the `e-print` source archive from `arxiv.org` |
| `europe-pmc` | REST `search`, `resultType=core` | `SRC:ID` such as `MED:28410191`, or a bare PMID | |
| `pubmed` | E-utilities `esearch` then `esummary` | numeric PMID | summaries carry no abstract |
| `openreview` | API 2 `notes/search` | note id | notes without a title are skipped |
| `dblp` | publication search API | none | |
| `huggingface` | papers search | arXiv id | `dailyPapers` lists one day's featured papers |
| `unpaywall` | none; search goes through `openalex` | none | `openAccess` looks up a DOI |

Each adapter builds its URLs from fixed host names and parses the response with a schema that names only the fields it reads. A response that does not match fails with `SCHOLAR_RESPONSE_INVALID` instead of producing partial records.

## Normalized record

`ScholarPaper` holds `source`, the source-native `id`, `title`, `authors`, and optional `publishedAt` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`), `venue`, `doi` (bare and lowercase), `arxivId`, `pmid`, `abstract`, `url`, `openAccessUrl`, and `citationCount`. Fields a source does not report stay absent; the service never invents them.

## Polite pool and rate limits

Every request carries `User-Agent: cantilune-scholar/1 (mailto:<contact>)`, and the OpenAlex, Crossref, Europe PMC, NCBI, and Unpaywall requests also carry the contact as the `mailto` or `email` parameter their polite pools ask for. `contact` is a required `Config` field with no default; the service fails at load when it is not an email address. The service sends no API keys, so every source is used in its anonymous pool.

Each source has a gate that spaces requests at least `minIntervalMs` apart, in arrival order. Defaults follow the sources' published guidance: `arxiv` 3000 ms, `semantic-scholar` and `dblp` 1000 ms, `pubmed` 340 ms, `openreview` and `huggingface` 200 ms, and 100 ms for the others. A 429 or 503 answer is retried up to `maxRetries` times. The wait is the `Retry-After` header (seconds or HTTP date) when present, otherwise `baseBackoffMs` doubled per retry. A wait above `maxBackoffMs`, or an exhausted budget, fails with `SCHOLAR_RATE_LIMITED` and `retryAfterMs`. A backoff holds every caller of that source, including callers already waiting for their slot. Sources never delay each other. Waits run on the injected clock and end early when the caller's `AbortSignal` fires.

## Cache

The `scholar_cache` storage domain (version 1) holds one table, `entries`, keyed `<source>|<operation>|<sha256 of the request fields>`. A row holds the source, the operation (`search`, `lookup`, `open-access`, or `daily`), `storedAt`, `expiresAt`, and the normalized payload. The payload is the result of the source call before the `publishedBefore` filter, so one cached search serves any cutoff. A row is fresh for `cacheTtlMs` (`0` disables the cache); a stale row is deleted on the next read, and the oldest rows are evicted beyond `cacheMaxEntries`. Archive downloads are never cached. Results report `cached: true` when no request was made. A cache hit makes no request and does not count against the source's spacing.

## Publication cutoff

`publishedBefore` (`YYYY-MM-DD`) removes records dated after the cutoff and records with no date, and `excluded` counts them. A year or month counts as ending on its last day, so a record dated `2017` passes only a cutoff of `2017-12-31` or later. A lookup that the cutoff excludes fails with `SCHOLAR_NOT_FOUND`.

## Network access

Requests leave the process through one `ScholarTransport` port. The default transport uses the runtime `fetch`, which honors the launcher's proxy policy. `ctx.web` fetch returns decoded text without response headers and cannot return binary archives, so it cannot carry the headers and `Retry-After` handling polite pools need. The transport accepts only `https:` URLs on the source's fixed hosts, follows at most `maxRedirects` redirects and only inside those hosts, applies `requestTimeoutMs`, and fails with `SCHOLAR_TOO_LARGE` when a body exceeds `maxResponseBytes` (`maxArchiveBytes` for archives).

<a id="mcp-server"></a>
## MCP server

`lib/mcp-server.js` is a self-contained bundle that serves four read-only tools over stdio: `scholar_search`, `scholar_lookup`, `scholar_open_access`, and `scholar_daily_papers`. It reads its configuration from the `DSH_SCHOLAR_MCP_CONFIG` environment variable as one JSON object validated by the same `Config` schema, and keeps its cache in memory because the process holds no storage domain. It has no bin and is started by an MCP client entry, for example `command: node` with the bundle path as its argument and `placement: environment`, so [`mcp-environment`](../../packages/experimental/mcp-environment/README.md) can run it inside the environment bound to an Agent. Service failures reach the model as tool errors of the form `<code>: <message>`, without URLs or the contact address.

## Error codes

Failures raise `ScholarError` (subclass of `HarnessError`) with `SCHOLAR_INPUT_INVALID`, `SCHOLAR_SOURCE_DISABLED`, `SCHOLAR_OPERATION_UNSUPPORTED`, `SCHOLAR_NOT_FOUND`, `SCHOLAR_RATE_LIMITED`, `SCHOLAR_HTTP_ERROR`, `SCHOLAR_RESPONSE_INVALID`, `SCHOLAR_TOO_LARGE`, `SCHOLAR_TRANSPORT_FAILED`, `SCHOLAR_ABORTED`, or `SCHOLAR_CLOSED`. Messages name the source and status and never carry URLs, query text, the contact address, or Host paths.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxscholar--scholarservice"></a>

### `ctx.scholar` — `ScholarService`

The `ctx.scholar` service.

```ts cordis-catalog
/**
 * Search one source.
 * @param request - source, query, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} on invalid input, a disabled or unsupporting source, or a failed request.
 */
search(request: ScholarSearchRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * Fetch one record by its source-native identifier.
 * @param request - source, identifier, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns the normalized record.
 * @throws {@link ScholarError} with `SCHOLAR_NOT_FOUND` when the source has no such record or the cutoff excludes it.
 */
lookup(request: ScholarLookupRequest, signal?: AbortSignal): Promise<ScholarLookupResult>

/**
 * Look up free full-text locations of a DOI through Unpaywall.
 * @param request - the DOI.
 * @param signal - aborts waits and the request.
 * @returns the open-access status.
 * @throws {@link ScholarError} when `unpaywall` is disabled or the request fails.
 */
openAccess(request: ScholarOpenAccessRequest, signal?: AbortSignal): Promise<ScholarOpenAccessResult>

/**
 * List the Hugging Face daily papers of one day.
 * @param request - optional day and limit.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `huggingface` is disabled or the request fails.
 */
dailyPapers(request: ScholarDailyRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * Download the source archive of one arXiv paper.
 * @param request - the arXiv identifier.
 * @param signal - aborts waits and the request.
 * @returns the archive bytes with their digest.
 * @throws {@link ScholarError} with `SCHOLAR_TOO_LARGE` when the archive exceeds `maxArchiveBytes`.
 */
arxivSource(request: ScholarArxivSourceRequest, signal?: AbortSignal): Promise<ScholarArchive>
```

Types: [ScholarArchive](scholar.md#sources-and-operations) · [ScholarArxivSourceRequest](scholar.md#sources-and-operations) · [ScholarDailyRequest](scholar.md#sources-and-operations) · [ScholarLookupRequest](scholar.md#sources-and-operations) · [ScholarLookupResult](scholar.md#sources-and-operations) · [ScholarOpenAccessRequest](scholar.md#sources-and-operations) · [ScholarOpenAccessResult](scholar.md#sources-and-operations) · [ScholarSearchRequest](scholar.md#sources-and-operations) · [ScholarSearchResult](scholar.md#sources-and-operations)

Source: [`packages/experimental/scholar/src/types.ts`](../../packages/experimental/scholar/src/types.ts)
<!-- END GENERATED cordis-surface -->
