# Scholar service

English | [中文](scholar.zh.md)

The scholar subsystem (`ctx.scholar`, provided by [`@moonweaveai/dsh-experimental-scholar`](../../packages/experimental/scholar/README.md)) is a polite-pool client for ten scholarly metadata sources with per-source rate limits and a durable response cache. It returns one normalized record shape for every source and applies a publication cutoff for as-of campaigns. The same operations are served over MCP stdio by `lib/mcp-server.js` for environments that hold no Host services. A second plugin, `@moonweaveai/dsh-experimental-scholar/zotero`, provides `ctx.zotero`: reads of one Zotero library with incremental sync, and writes that need an approval. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the service.

<a id="sources-and-operations"></a>
## Sources and operations

| Source id | Search | Lookup identifier | Other |
|---|---|---|---|
| `openalex` | `GET /works` | work id such as `W2741809807`, or a DOI | |
| `semantic-scholar` | Graph API `paper/search` | 40-character paper id, or `DOI:`, `ARXIV:`, `PMID:`, `PMCID:`, `CorpusId:`, `MAG:`, `ACL:` followed by the id | `authorPapers` lists an author's papers; `citations` lists the papers that cite a paper, or the papers it cites |
| `crossref` | `GET /works` | DOI | |
| `arxiv` | Atom API on `export.arxiv.org`; `categories`, `submittedAfter`, `submittedBefore`, and `sort` narrow it at the source | arXiv id with an optional version | `arxivSource` downloads the `e-print` source archive from `arxiv.org` |
| `europe-pmc` | REST `search`, `resultType=core` | `SRC:ID` such as `MED:28410191`, or a bare PMID | |
| `pubmed` | E-utilities `esearch` then `esummary` | numeric PMID | summaries carry no abstract |
| `openreview` | API 2 `notes/search` | note id | notes without a title are skipped; `venuePapers` lists a venue's notes, newest first |
| `dblp` | publication search API | none | |
| `huggingface` | papers search | arXiv id | `dailyPapers` lists one day's featured papers |
| `unpaywall` | none; search goes through `openalex` | none | `openAccess` looks up a DOI |

Each adapter builds its URLs from fixed host names and parses the response with a schema that names only the fields it reads. A response that does not match fails with `SCHOLAR_RESPONSE_INVALID` instead of producing partial records.

## Normalized record

`ScholarPaper` holds `source`, the source-native `id`, `title`, `authors`, and optional `publishedAt` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`), `venue`, `doi` (bare and lowercase), `arxivId`, `pmid`, `abstract`, `url`, `openAccessUrl`, and `citationCount`. Fields a source does not report stay absent; the service never invents them. Every result also carries `retrievedAt`, the time the source answered: the time of the call, or on a cached result the time its cache row was stored. A timestamp the source reports outside the representable date range leaves the record undated.

## Polite pool and rate limits

Every request carries `User-Agent: cantilune-scholar/1 (mailto:<contact>)`, and the OpenAlex, Crossref, Europe PMC, NCBI, and Unpaywall requests also carry the contact as the `mailto` or `email` parameter their polite pools ask for. `contact` is a required `Config` field with no default; the service fails at load when it is not an email address. The service sends no API keys, so every source is used in its anonymous pool.

Each source has a gate that spaces requests at least `minIntervalMs` apart, in arrival order. Defaults follow the sources' published guidance: `arxiv` 3000 ms, `semantic-scholar` and `dblp` 1000 ms, `pubmed` 340 ms, `openreview` and `huggingface` 200 ms, and 100 ms for the others. A 429 or 503 answer is retried up to `maxRetries` times. The wait is the `Retry-After` header (seconds or HTTP date) when present, otherwise `baseBackoffMs` doubled per retry. A wait above `maxBackoffMs`, or an exhausted budget, fails with `SCHOLAR_RATE_LIMITED` and `retryAfterMs`. A backoff holds every caller of that source, including callers already waiting for their slot. Sources never delay each other. Waits run on the injected clock and end early when the caller's `AbortSignal` fires.

## Cache

The `scholar_cache` storage domain (version 1) holds one table, `entries`, keyed `<source>|<operation>|<sha256 of the request fields>`. A row holds the source, the operation (`search`, `lookup`, `open-access`, or `daily`; the venue, author, and citation listings use `search` with their own key fields), `storedAt`, `expiresAt`, and the normalized payload. The payload is the result of the source call before the `publishedBefore` filter, so one cached search serves any cutoff. A row is fresh for `cacheTtlMs` (`0` disables the cache); a stale row is deleted on the next read, and the oldest rows are evicted beyond `cacheMaxEntries`. Archive downloads are never cached. Results report `cached: true` when no request was made. A cache read or write that fails raises `SCHOLAR_CACHE_FAILED` instead of being skipped, and `requestTimeoutMs` and `cacheTtlMs` have upper bounds (2147483647 ms and 100 years) that fail at load. A cache hit makes no request and does not count against the source's spacing.

## Publication cutoff

`publishedBefore` (`YYYY-MM-DD`) removes records dated after the cutoff and records with no date, and `excluded` counts them. A year or month counts as ending on its last day, so a record dated `2017` passes only a cutoff of `2017-12-31` or later. A lookup that the cutoff excludes fails with `SCHOLAR_NOT_FOUND`.

## Network access

Requests leave the process through one `ScholarTransport` port. The default transport uses the runtime `fetch`, which honors the launcher's proxy policy. `ctx.web` fetch returns decoded text without response headers and cannot return binary archives, so it cannot carry the headers and `Retry-After` handling polite pools need. The transport accepts only `https:` URLs on the source's fixed hosts, follows at most `maxRedirects` redirects and only inside those hosts, applies `requestTimeoutMs`, and fails with `SCHOLAR_TOO_LARGE` when a body exceeds `maxResponseBytes` (`maxArchiveBytes` for archives).

<a id="mcp-server"></a>
## MCP server

`lib/mcp-server.js` is a self-contained bundle that serves seven read-only tools over stdio: `scholar_search`, `scholar_lookup`, `scholar_open_access`, `scholar_daily_papers`, `scholar_venue_papers`, `scholar_author_papers`, and `scholar_citations`. Each description tells the model the results are untrusted content from public sources. It reads its configuration from the `DSH_SCHOLAR_MCP_CONFIG` environment variable as one JSON object validated by the same `Config` schema, and keeps its cache in memory because the process holds no storage domain. It has no bin and is started by an MCP client entry (`transport: stdio`, `serverName`, `command: node` with the bundle path as its argument, and `placement: environment`), so [`mcp-environment`](../../packages/experimental/mcp-environment/README.md) can run it inside the environment bound to an Agent. Service failures reach the model as tool errors of the form `<code>: <message>`, without URLs or the contact address. Once the repinned `env-core` image ships the bundle, it is at `/opt/cantilune/scholar-mcp-server.mjs`; for an older image, copy it into the workspace volume as `scholar-mcp-server.mjs`. Rate limits are kept per process, so a Host and an MCP server that use one source do not coordinate.

<a id="zotero-connector"></a>
## Zotero connector

`ctx.zotero` talks to one library of the Zotero Web API v3. `libraryType` (`user` or `group`), `libraryId`, `baseUrl` (an origin: `https`, or `http` on a loopback host for local test servers), `pageSize` (at most 100), `maxResults`, `minIntervalMs`, `requestTimeoutMs`, `maxResponseBytes`, `maxRetries`, `baseBackoffMs`, `maxBackoffMs`, `maxWriteChars`, `maxTags`, `maxCreators`, `maxCollections`, `maxAbstractChars`, `notePreviewChars`, and `maxPendingApprovals` are validated `Config` fields; a bad value, a `baseUrl` with a path or credentials, or an unknown key fails at load. The transport stays on the configured origin, follows no redirect, and caps every body. `ZoteroTransport` is the port a host or test substitutes.

Reads: `collections`, `items` (top-level items by default, or with children), `item`, and `children` follow `Total-Results` pagination in pages of `pageSize` until `limit` or the end, and report `total` and `truncated`; a truncated `collections` or `items` result carries `next` for `cursor`, and a page that is empty before `total` is reached fails with `ZOTERO_RESPONSE_INVALID`. Every result carries the `Last-Modified-Version` of the library; pages that disagree fail with `ZOTERO_CONFLICT`, so a result never mixes two library versions. Items are normalized to `ZoteroItem`; attachments carry `linkMode`, `contentType`, `filename`, `md5`, and `url` only, never a Host path, and library text such as titles and notes is untrusted data.

Incremental sync: `changes({ since })` sends `If-Modified-Since-Version` on its first request. A `304 Not Modified` returns `modified: false` and the same `version`. Otherwise it returns the items and collections modified after `since`, including those in the trash (marked `deleted`), the keys from `/deleted` (read on the first call only), and the `version` of the items read, which the caller keeps and passes next time. A `truncated` result carries `next`; passing it as `cursor` continues the same read and fails with `ZOTERO_CONFLICT` when the library version moved. Only a result that is not truncated gives a `version` to keep. The service stores no cursor.

Rate limits: a `Backoff` header on any answer holds every later request for that many seconds. A `Retry-After` on `429` or `503` is waited for, otherwise `baseBackoffMs` doubled per retry, up to `maxRetries`. A wait above `maxBackoffMs`, whether from `Retry-After` or a standing `Backoff`, fails with `ZOTERO_RATE_LIMITED` and `retryAfterMs` instead of waiting. Waits run on the injected clock and end when the caller's `AbortSignal` fires.

Credentials: `apiKeyRef` names a credential reference, resolved through `ctx.credentials` before each request so a rotated key applies at once and a caller that an access grant refuses has no credential. The key reaches only the `Zotero-API-Key` header. It is not part of any URL, configuration, error, tool result, approval prompt, or log line, and errors carry no `cause` because a transport failure object can hold the request. A missing credential fails with `ZOTERO_CREDENTIAL_MISSING` naming the reference.

Writes are `publish`-class actions (decision D13 in the [delivery plan](../../.agents/skills/dsh-stage2-delivery/references/plan.md)). `zotero_write` declares `publish` to `ctx.autonomy` and registers a `tools/pre-execute` gate that shows the approver the whole write (library, action, and every field), requires a fresh approval so no standing allowance covers it, and records its SHA-256 digest for the Session and call id; a Session holds at most `maxPendingApprovals` recorded writes, and the entry is cleared when the call ends. Text with control or invisible characters is refused, so the approver sees what is sent. `ctx.zotero.write(request, { sessionId, callId })` prepares the same write, takes the recorded digest once, and refuses with `ZOTERO_APPROVAL_REQUIRED` when none matches, before it reads the credential or sends a request. A write longer than `maxWriteChars`, or with a malformed field, is refused at the gate before anyone is asked. `add-item` and `add-note` send one object with a `Zotero-Write-Token` that retries repeat; `update-item` sends `If-Unmodified-Since-Version` with the version the caller read and fails with `ZOTERO_CONFLICT` when the item changed. A note is stored as escaped HTML paragraphs. When Zotero accepts the request but refuses the object, the write fails with `ZOTERO_WRITE_REJECTED` and Zotero's reason, quoted up to 200 characters.

Tools: `zotero_read` (`collections`, `items`, `item`, `children`, `changes`; `continuation` resumes a truncated result) is a read effect declared as `read`; `zotero_write` (`add_item`, `add_note`, `update_item`) is a write effect declared as `publish`. Failures reach the model as `<code>: <message>`; a denial reaches it as the approval service's refusal text. Results of both tools are untrusted content; their taint labels belong to the `taint` plugin.

Zotero failures raise `ZoteroError` with `ZOTERO_INPUT_INVALID`, `ZOTERO_APPROVAL_REQUIRED`, `ZOTERO_CREDENTIAL_MISSING`, `ZOTERO_FORBIDDEN`, `ZOTERO_NOT_FOUND`, `ZOTERO_CONFLICT`, `ZOTERO_WRITE_REJECTED`, `ZOTERO_RATE_LIMITED`, `ZOTERO_HTTP_ERROR`, `ZOTERO_RESPONSE_INVALID`, `ZOTERO_TOO_LARGE`, `ZOTERO_TRANSPORT_FAILED`, `ZOTERO_ABORTED`, or `ZOTERO_CLOSED`. Messages name the status and the credential reference and never carry URLs or the API key. `ZOTERO_WRITE_REJECTED` quotes up to 200 characters of Zotero's reason, which can echo library content.

## Error codes

Failures raise `ScholarError` (subclass of `HarnessError`) with `SCHOLAR_INPUT_INVALID`, `SCHOLAR_SOURCE_DISABLED`, `SCHOLAR_OPERATION_UNSUPPORTED`, `SCHOLAR_NOT_FOUND`, `SCHOLAR_RATE_LIMITED`, `SCHOLAR_HTTP_ERROR`, `SCHOLAR_RESPONSE_INVALID`, `SCHOLAR_TOO_LARGE`, `SCHOLAR_TRANSPORT_FAILED`, `SCHOLAR_CACHE_FAILED`, `SCHOLAR_ABORTED`, or `SCHOLAR_CLOSED`. Messages name the source and status and never carry URLs, query text, the contact address, or Host paths.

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

/**
 * List the notes of one OpenReview venue, newest first.
 * @param request - venue id, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `openreview` is disabled, the venue id is malformed, or the request fails.
 */
venuePapers(request: ScholarVenueRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * List the papers of one Semantic Scholar author.
 * @param request - author id, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `semantic-scholar` is disabled, the author id is malformed, or the request fails.
 */
authorPapers(request: ScholarAuthorRequest, signal?: AbortSignal): Promise<ScholarSearchResult>

/**
 * List the papers that cite a Semantic Scholar paper, or the papers it cites.
 * @param request - paper id, direction, limit, and optional publication cutoff.
 * @param signal - aborts waits and the request.
 * @returns normalized records.
 * @throws {@link ScholarError} when `semantic-scholar` is disabled, the paper id is malformed, or the request fails.
 */
citations(request: ScholarCitationsRequest, signal?: AbortSignal): Promise<ScholarSearchResult>
```

Types: [ScholarArchive](scholar.md#sources-and-operations) · [ScholarArxivSourceRequest](scholar.md#sources-and-operations) · [ScholarAuthorRequest](scholar.md#sources-and-operations) · [ScholarCitationsRequest](scholar.md#sources-and-operations) · [ScholarDailyRequest](scholar.md#sources-and-operations) · [ScholarLookupRequest](scholar.md#sources-and-operations) · [ScholarLookupResult](scholar.md#sources-and-operations) · [ScholarOpenAccessRequest](scholar.md#sources-and-operations) · [ScholarOpenAccessResult](scholar.md#sources-and-operations) · [ScholarSearchRequest](scholar.md#sources-and-operations) · [ScholarSearchResult](scholar.md#sources-and-operations) · [ScholarVenueRequest](scholar.md#sources-and-operations)

Source: [`packages/experimental/scholar/src/types.ts`](../../packages/experimental/scholar/src/types.ts)
<!-- END GENERATED cordis-surface -->
