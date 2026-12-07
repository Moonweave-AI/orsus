# Scholar service

English | [中文](scholar.zh.md)

The scholar subsystem (`ctx.scholar`, provided by [`@moonweaveai/cantilune-experimental-scholar`](../../packages/experimental/scholar/README.md)) is a polite-pool client for ten scholarly metadata sources with per-source rate limits and a durable response cache. It returns one normalized record shape for every source and applies a publication cutoff for as-of campaigns. The same operations are served over MCP stdio by `lib/mcp-server.js` for environments that hold no Host services. A second plugin, `@moonweaveai/cantilune-experimental-scholar/zotero`, provides `ctx.zotero`: reads of one Zotero library with incremental sync, and writes that need an approval. A third plugin, `@moonweaveai/cantilune-experimental-scholar/literature`, provides `ctx.literature`: the [literature funnel](#literature-funnel) that ranks the papers a resident watches into notifications, a digest, Space database rows, and located evidence claims. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the service.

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

`ScholarPaper` holds `source`, the source-native `id`, `title`, `authors`, and optional `publishedAt` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`), `venue`, `doi` (bare and lowercase), `arxivId`, `pmid`, `pmcid`, `abstract`, `url`, `openAccessUrl`, and `citationCount`. Fields a source does not report stay absent; the service never invents them. Every result also carries `retrievedAt`, the time the source answered: the time of the call, or on a cached result the time its cache row was stored. A timestamp the source reports outside the representable date range leaves the record undated.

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

<a id="literature-funnel"></a>
## Literature funnel

`ctx.literature` is provided by the optional `@moonweaveai/cantilune-experimental-scholar/literature` plugin (`scholar-literature`). It turns watched sources into ranked reading for a resident: it polls the watches, scores each unseen paper against the resident's active campaigns and user-model interests, notifies the owner about papers at or above `notifyThreshold` with a one-paragraph takeaway, queues the others as a digest, reads the full text of notified papers, writes one row per paper to a Space database, and records located claims in the evidence ledger. It needs `storageDomain`, `scholar`, `evidence`, `intervention`, `userModel`, `workspaceDomain`, `heartbeat`, `web`, and `residents`; `zotero` is used when mounted.

A watch belongs to one resident, optionally names a campaign, and has one of six specs: `arxiv` (categories and an optional query), `openreview` (venue id), `author` (Semantic Scholar author id), `citations` (Semantic Scholar paper id), `daily-papers` (Hugging Face daily papers), or `feed` (a feed-collector source, flow, and optional resource, read only while the owner holds an enabled subscription). Equal specs of one resident and campaign share one id. Watches come from `addWatch` or from the `watches` Config list, at most `maxWatchesPerResident` per resident, and live in the `literature_watch` storage domain (tables `watches`, `papers`, `databases`, and `digests`).

The plugin registers one agenda provider in the heartbeat `check` class, which polls and lists failed sources and papers, and one in the `learn` class, which also hands out the digest. A watch is polled at most once per `pollIntervalMinutes`, counted from its last poll or last failure, and concurrent calls for one resident share one poll. A poll keeps at most `maxPapersPerPoll` unseen papers; a paper seen before is never scored again. A failing source records its typed code on the watch and appears as an agenda item while the other sources continue. Every Config field named here, and every endpoint, size bound, and timeout the funnel adds (`europePmcFullTextUrl`, `fetchTimeoutMs`, `maxFullTextChars`, `maxArchiveEntries`), is validated at load. A bad value, an unknown key, or an inconsistent digest bound fails at load.

Scoring combines two kinds of terms by noisy-OR into a score in `[0, 1]`: the title and keywords of each active campaign, listed by sources added with `registerCampaigns` (weight `campaignWeight`), and the user-model preferences whose key starts with `interestKeyPrefix` (weight `interestWeight`). A paper at or above `notifyThreshold` is sent to the intervention service for the owner, up to `maxNotifiesPerPoll` per poll, with its title, a takeaway of at most `takeawayChars` characters that states why it matched, and the configured `notifyUrgency` and `notifyConfidence`. A paper below the threshold and at or above `digestMinScore` is queued as a digest; one below `digestMinScore` is stored as seen and ignored. A refused notification is reported as a `notify` paper failure and the paper joins the digest. `takeDigest` returns at most `digestMaxPapers` queued papers, best score first, once at least `digestMinPapers` wait and `digestIntervalHours` have passed since the last digest, and marks them as handed out in one transaction.

With `indexNotified`, a poll reads the full text of up to `maxIndexPerPoll` notified papers. The routes in `extractionOrder` are tried in order and the first that yields text wins: `arxiv-source` (the TeX source archive, so equations and captions are exact), `unpaywall` (an open-access PDF), `europe-pmc` (JATS full text fetched through `ctx.web`), and `zotero` (a PDF attachment of the paper's library item). A route that does not apply to the paper is skipped; when every route fails, indexing fails with `LITERATURE_NO_FULL_TEXT` and the message lists each route's code. PDF routes need a `PdfExtractor` passed to `createLiteraturePlugin`; without one they fail with `LITERATURE_EXTRACTOR_UNAVAILABLE`.

A deterministic analyzer reads the extracted text and fills the database fields without a model call. The database is created in the Space named by `spaceId` on first use, titled `databaseTitle`, with the columns Paper, Problem, Core idea, Key equations, Datasets, Baselines, Headline numbers, Limitations, Code, Figures and tables, Link, Full text from, and Relevance; a later index of the same paper updates its row. Each located claim becomes an evidence claim through `ctx.evidence`, with a source whose locator names the page, section, figure, or table. The claim cites the Session of the resident's most recently active open thread at event sequence 0, unless the host passes another origin; when the resident has no open thread, indexing fails with `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`. Claims are stored unverified at `claimConfidence`.

The funnel adds no tool. A resident sees a notification through the intervention service and the digest as agenda items in its heartbeat tick, each item one line of at most 400 characters: `literature-digest: 1. <title> (relevance <score>): <takeaway> [literature-paper:<key>]`. Titles, abstracts, and takeaways come from public sources and stay untrusted data.

Literature failures raise `LiteratureError` with `LITERATURE_INPUT_INVALID`, `LITERATURE_WATCH_NOT_FOUND`, `LITERATURE_PAPER_NOT_FOUND`, `LITERATURE_SOURCE_FAILED`, `LITERATURE_CAMPAIGN_INACTIVE`, `LITERATURE_NO_FULL_TEXT`, `LITERATURE_EXTRACTOR_UNAVAILABLE`, `LITERATURE_ARCHIVE_INVALID`, `LITERATURE_FETCH_FAILED`, `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`, `LITERATURE_DATABASE_FAILED`, `LITERATURE_NOTIFY_FAILED`, or `LITERATURE_CLOSED`. Messages never carry URLs, credentials, or Host paths.

## Error codes

Failures raise `ScholarError` (subclass of `HarnessError`) with `SCHOLAR_INPUT_INVALID`, `SCHOLAR_SOURCE_DISABLED`, `SCHOLAR_OPERATION_UNSUPPORTED`, `SCHOLAR_NOT_FOUND`, `SCHOLAR_RATE_LIMITED`, `SCHOLAR_HTTP_ERROR`, `SCHOLAR_RESPONSE_INVALID`, `SCHOLAR_TOO_LARGE`, `SCHOLAR_TRANSPORT_FAILED`, `SCHOLAR_CACHE_FAILED`, `SCHOLAR_ABORTED`, or `SCHOLAR_CLOSED`. Messages name the source and status and never carry URLs, query text, the contact address, or Host paths.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdeepresearch--deepresearchservice"></a>

### `ctx.deepResearch` — `DeepResearchService`

The `ctx.deepResearch` service interface.

```ts cordis-catalog
/**
 * Run the full deep-research pipeline: plan sub-questions, execute breadth-first web and scholar search,
 * read sources, extract claims with verbatim excerpts into `ctx.evidence`, verify against independent sources,
 * mark contradictions, verify citations, and return the structured cited report.
 * @param request - research query, session attribution fields, optional cutoff, and overrides.
 * @returns the structured cited report with evidence claim ids and rubric evaluation.
 * @throws DeepResearchError on invalid input, unavailable backends, timeout, abort, disposal, or strict citation failure.
 */
run(request: DeepResearchRequest): Promise<DeepResearchReport>

/**
 * Verify every citation in an existing report through `ctx.verifiers` (`citation` verifier) when mounted,
 * or directly against `ctx.evidence`.
 * @param report - report whose cited sentences should be verified.
 * @param options - recording principal, session, seq, cwd, and optional abort signal.
 * @returns citation verification summary with any rejected findings.
 */
verifyReportCitations(report: DeepResearchReport, options: CitationVerifyCallOptions): Promise<CitationCheckSummary>

/**
 * Evaluate a report against the internal cited-report rubric using the configured pass threshold.
 * @param report - report to evaluate.
 * @returns rubric score, per-criterion breakdown, and findings.
 */
evaluateReport(report: DeepResearchReport): CitedReportRubricResult

/**
 * Build a `WorkflowStartRequest` template (without `parent`) configured with validated deployment settings.
 * @param args - query, optional cutoff, and optional per-run caps.
 * @returns workflow start payload ready to combine with `parent` and pass to `ctx.workflowEngine.start()`.
 */
buildWorkflowStartRequest(args: DeepResearchWorkflowArgs): DeepResearchWorkflowStartTemplate
```

Source: [`packages/experimental/deep-research/src/types.ts`](../../packages/experimental/deep-research/src/types.ts)

<a id="ctxliterature--literatureservice"></a>

### `ctx.literature` — `LiteratureService`

The `ctx.literature` service.

```ts cordis-catalog
/**
 * Add a watch, or return the stored one with the same content.
 * @param request - resident, optional campaign, and what to poll.
 * @returns the stored watch.
 * @throws {LiteratureError} `LITERATURE_INPUT_INVALID` for a malformed spec or a resident over the watch limit.
 */
addWatch(request: WatchRequest): Promise<WatchRecord>

/**
 * Remove a watch; papers it found stay.
 * @param resident - owning resident.
 * @param id - watch id.
 * @returns after the watch is gone.
 * @throws {LiteratureError} `LITERATURE_WATCH_NOT_FOUND` when no such watch exists.
 */
removeWatch(resident: ResidentId, id: LiteratureWatchId): Promise<void>

/**
 * List a resident's watches.
 * @param resident - owning resident.
 * @returns the watches ordered by creation time.
 */
watches(resident: ResidentId): readonly WatchRecord[]

/**
 * Poll the due watches, score new papers, notify above the threshold, keep the rest for the digest, and index notified papers.
 * A failing watch or paper is reported in the result and never hides the others.
 * @param resident - resident to poll for.
 * @param signal - aborts the poll.
 * @returns what the poll did.
 * @throws {LiteratureError} `LITERATURE_CLOSED` after disposal.
 */
poll(resident: ResidentId, signal?: AbortSignal): Promise<PollReport>

/**
 * List the papers waiting for a digest, best first.
 * @param resident - owning resident.
 * @returns papers with triage `digest`, ordered by score then recency.
 */
digest(resident: ResidentId): readonly PaperRecord[]

/**
 * Hand out the best waiting papers and mark them `digested`.
 * @param resident - owning resident.
 * @returns the handed-out papers, best first; empty when fewer than `digestMinPapers` wait or the digest interval has not passed.
 */
takeDigest(resident: ResidentId): Promise<readonly PaperRecord[]>

/**
 * List stored papers.
 * @param resident - owning resident.
 * @param filter - triage state and limit.
 * @returns papers, newest first.
 */
papers(resident: ResidentId, filter?: PaperFilter): readonly PaperRecord[]

/**
 * Extract one paper, write its Space database row, and record its located claims in the evidence ledger.
 * Indexing a paper again updates nothing and returns the stored result.
 * @param resident - owning resident.
 * @param key - paper key.
 * @param signal - aborts the indexing.
 * @returns the stored index state.
 * @throws {LiteratureError} `LITERATURE_PAPER_NOT_FOUND`, `LITERATURE_NO_FULL_TEXT`,
 * `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`, `LITERATURE_DATABASE_FAILED`, or `LITERATURE_CLOSED`.
 */
index(resident: ResidentId, key: PaperKey, signal?: AbortSignal): Promise<IndexState>

/**
 * Add a source of active campaigns. An effect: pass the disposer to `ctx.effect`.
 * @param source - the campaign source.
 * @returns a disposer that removes the source.
 */
registerCampaigns(source: CampaignInterestSource): () => void
```

Types: [CampaignInterestSource](scholar.md#literature-funnel) · [IndexState](scholar.md#literature-funnel) · [LiteratureWatchId](scholar.md#literature-funnel) · [PaperFilter](scholar.md#literature-funnel) · [PaperKey](scholar.md#literature-funnel) · [PaperRecord](scholar.md#literature-funnel) · [PollReport](scholar.md#literature-funnel) · [ResidentId](resident.md) · [WatchRecord](scholar.md#literature-funnel) · [WatchRequest](scholar.md#literature-funnel)

Source: [`packages/experimental/scholar/src/literature/types.ts`](../../packages/experimental/scholar/src/literature/types.ts)

<a id="ctxresearchloop--researchloopservice"></a>

### `ctx.researchLoop` — `ResearchLoopService`

The `ctx.researchLoop` service interface.

```ts cordis-catalog
/**
 * Register a custom publication or document venue template (such as `'journal-nature'`, `'patent-uspto'`,
 * `'whitepaper'`, or `'due-diligence'`) alongside the seven built-in venues.
 * @param template - venue template specification (`skillName` defaults to `venue-<id>`).
 * @returns idempotent disposer removing the registered venue.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate venue id.
 */
registerVenue(template: VenueTemplateInput): () => void

/**
 * Look up a built-in or registered custom venue template by id.
 * @param venueId - venue identifier.
 * @returns the matching venue template specification, or `undefined` when unregistered.
 */
getVenue(venueId: ManuscriptVenueId): VenueTemplateSpec | undefined

/**
 * List all currently registered venue templates (built-ins followed by custom venues).
 * @returns registered venue specifications.
 */
listVenues(): readonly VenueTemplateSpec[]

/**
 * Register a custom manuscript reviewer role rubric (for example `'legal-compliance'` or `'system-security'`)
 * alongside the four built-in reviewer roles.
 * @param roleDef - reviewer role rubric specification.
 * @returns idempotent disposer removing the registered reviewer role.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate role id.
 */
registerReviewerRole(roleDef: ReviewerRoleSpec): () => void

/**
 * Look up a built-in or registered custom reviewer role rubric by role id.
 * @param role - reviewer role identifier.
 * @returns the matching rubric specification, or `undefined` when unregistered.
 */
getReviewerRole(role: ManuscriptReviewerRole): ReviewerRoleSpec | undefined

/**
 * List all currently registered reviewer role rubrics (built-ins followed by custom roles).
 * @returns registered reviewer role specifications.
 */
listReviewerRoles(): readonly ReviewerRoleSpec[]

/**
 * Create a new campaign with its initial `frame` node and mirror it to Space when mounted.
 * @param input - title, question, optional criteria, budget, `asOf` cutoff, Space id, and actor.
 * @returns the initial campaign snapshot.
 */
createCampaign(input: CreateCampaignInput): Promise<CampaignSnapshot>

/**
 * Read one campaign with all of its nodes and edges.
 * @param campaignId - campaign identifier.
 * @returns the snapshot, or `undefined` when absent.
 */
getCampaign(campaignId: CampaignId): CampaignSnapshot | undefined

/**
 * List all stored campaigns in creation order.
 * @returns every campaign header record.
 */
listCampaigns(): readonly CampaignRecord[]

/**
 * Read one campaign node.
 * @param nodeId - node identifier.
 * @returns the node record, or `undefined` when absent.
 */
getNode(nodeId: CampaignNodeId): CampaignNodeRecord | undefined

/**
 * List nodes of one campaign, optionally filtered by kind or status.
 * @param campaignId - owning campaign identifier.
 * @param filter - optional kind and status filter.
 * @returns matching nodes in creation order.
 */
listNodes(campaignId: CampaignId, filter?: CampaignNodeFilter): readonly CampaignNodeRecord[]

/**
 * List edges of one campaign, optionally filtered by kind or endpoint.
 * @param campaignId - owning campaign identifier.
 * @param filter - optional edge filter.
 * @returns matching edges in creation order.
 */
listEdges(campaignId: CampaignId, filter?: CampaignEdgeFilter): readonly CampaignEdgeRecord[]

/**
 * Add a node to a campaign graph. Refuses `hypothesis` or `experiment` nodes whose path is excluded.
 * @param input - node kind, title, path, optional parent links, and metadata.
 * @returns the stored node record.
 * @throws ResearchLoopError `RESEARCH_LOOP_EXCLUDED_PATH` when the path matches an `excludes` edge.
 */
addNode(input: AddNodeInput): Promise<CampaignNodeRecord>

/**
 * Add a directed edge between two nodes of the same campaign.
 * @param input - endpoints, edge kind, and optional reason/excluded path.
 * @returns the stored edge record.
 */
addEdge(input: AddEdgeInput): Promise<CampaignEdgeRecord>

/**
 * Update a node's lifecycle status and optional summary, score, failure reason, claims, or metadata.
 * @param nodeId - node to update.
 * @param status - destination status.
 * @param options - optional updated fields.
 * @returns the updated node record.
 */
updateNodeStatus( nodeId: CampaignNodeId, status: CampaignNodeStatus, options?: UpdateNodeStatusOptions, ): Promise<CampaignNodeRecord>

/**
 * `pivot_framing` operator: create a revised `frame` node, convert the falsified branch into a
 * `negative-result` node, and attach `excludes` edge(s) so later search never proposes that path again.
 * @param input - campaign, falsified node, revised question, reason, and optional extra excluded paths.
 * @returns the new frame, converted negative-result node, and created edges.
 */
pivotFraming(input: PivotFramingInput): Promise<PivotFramingResult>

/**
 * `spawn_ablation_from_manuscript` operator: suspend a `manuscript-section` node and spawn blocking
 * `experiment` child nodes requiring both `baseline` and `ablation` kinds.
 * @param input - campaign, target manuscript section, reason, and experiment specifications.
 * @returns the suspended section, spawned experiment nodes, and edges.
 * @throws ResearchLoopError `RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING` when `baseline` or `ablation` is absent.
 */
spawnAblationFromManuscript(input: SpawnAblationInput): Promise<SpawnAblationResult>

/**
 * Resume a suspended `manuscript-section` node once every blocking experiment node has completed with verified results.
 * @param sectionNodeId - suspended `manuscript-section` node id.
 * @returns the resumed manuscript section node.
 * @throws ResearchLoopError `RESEARCH_LOOP_INVALID_TRANSITION` if blocking experiments are incomplete or unverified.
 */
resumeManuscriptSection(sectionNodeId: CampaignNodeId): Promise<CampaignNodeRecord>

/**
 * `targeted_literature_probe` operator: attach a `survey` child node to any node, run a focused
 * literature/deep-research probe honoring `frame.asOf`, and return the synthesis to the parent node.
 * @param input - campaign, parent node, query, session attribution, and optional caps/signal.
 * @returns the `survey` node, updated parent node, edge, and probe findings.
 */
targetedLiteratureProbe(input: TargetedLiteratureProbeInput): Promise<TargetedLiteratureProbeResult>

/**
 * `retract` operator: retract claims of a superseded run via `ctx.evidence`, mark the run/node retracted,
 * and cascade `'stale'` onto all dependent `manuscript-section` and downstream nodes.
 * @param input - campaign, node and/or run id, actor, and retraction reason.
 * @returns retracted nodes, retracted claims, and downstream stale nodes.
 */
retract(input: RetractInput): Promise<RetractResult>

/**
 * Execute a suite of experiment nodes in isolated branch environments (`snapshot` or `worktree`),
 * enforcing required `baseline` and `ablation` roles, scoring outcomes, recording failure reasons durably,
 * and resuming any suspended `manuscript-section` whose blocking experiments are all verified.
 * @param input - campaign, experiment node ids, actor, session, and optional abort signal.
 * @returns updated experiment nodes and any resumed manuscript section ids.
 */
runExperimentSuite(input: RunExperimentSuiteInput): Promise<RunExperimentSuiteResult>

/**
 * Evaluate one node through the configured evaluator port and persist its numeric score.
 * @param nodeId - node to score.
 * @returns the updated node record with `score` set.
 */
evaluateNode(nodeId: CampaignNodeId): Promise<CampaignNodeRecord>

/**
 * Return every canonical path fingerprint excluded by `excludes` edges in a campaign.
 * @param campaignId - campaign identifier.
 * @returns deduplicated list of excluded path fingerprints.
 */
excludedPaths(campaignId: CampaignId): readonly PathFingerprint[]

/**
 * Check whether a proposed path matches any `excludes` edge in a campaign.
 * @param campaignId - campaign identifier.
 * @param path - raw or normalized branch path.
 * @returns `true` when the path is excluded.
 */
isPathExcluded(campaignId: CampaignId, path: string): boolean

/**
 * Filter proposed hypothesis or experiment candidates, removing every path covered by an `excludes` edge.
 * @param campaignId - campaign identifier.
 * @param candidates - proposed search candidates.
 * @returns only candidates whose path is not excluded.
 */
proposeCandidates( campaignId: CampaignId, candidates: readonly ProposedCandidate[], ): readonly ProposedCandidate[]

/**
 * Best-first selection over eligible `'planned'` candidate nodes, strictly skipping excluded paths
 * and returning the highest-scoring admissible node.
 * @param campaignId - campaign identifier.
 * @param options - optional node kind filter.
 * @returns the selected node, or `undefined` when no admissible planned node exists.
 */
selectNextCandidate( campaignId: CampaignId, options?: SelectCandidateOptions, ): CampaignNodeRecord | undefined

/**
 * Create a human checkpoint node, pause the campaign, and post a continuation inbox item.
 * @param input - campaign, title, summary, recipients, poster ref, and optional parent node.
 * @returns the durable open checkpoint record.
 */
createCheckpoint(input: CreateCheckpointInput): Promise<CheckpointRecord>

/**
 * Settle an open checkpoint with `continue`, `redirect`, or `stop`, resuming the campaign **exactly once**.
 * Any repeat settlement or double-approve throws `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED`.
 * @param input - checkpoint id, decision, human actor, optional note, and optional redirect framing.
 * @returns updated campaign, checkpoint node, settled checkpoint record, and optional redirect frame.
 * @throws ResearchLoopError `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED` on duplicate settlement.
 */
decideCheckpoint(input: DecideCheckpointInput): Promise<DecideCheckpointResult>

/**
 * Read one checkpoint record by id.
 * @param checkpointId - checkpoint identifier.
 * @returns the checkpoint record, or `undefined` when absent.
 */
getCheckpoint(checkpointId: CheckpointId): CheckpointRecord | undefined

/**
 * Register a listener notified exactly once when a checkpoint settles and resumes a campaign.
 * @param listener - resume handler.
 * @returns disposer removing the listener.
 */
onCheckpointResume(listener: CheckpointResumeListener): () => void

/**
 * Bind a live Session to a campaign so `frame.asOf` cutoff hooks and activation injection apply automatically.
 * @param sessionId - Session to bind.
 * @param campaignId - campaign governing that Session.
 * @returns disposer removing the binding.
 */
bindSession(sessionId: SessionId, campaignId: CampaignId): () => void

/**
 * Look up the campaign currently bound to a Session.
 * @param sessionId - Session identifier.
 * @returns the bound campaign record, or `undefined`.
 */
campaignForSession(sessionId: SessionId): CampaignRecord | undefined

/**
 * Read the active `YYYY-MM-DD` point-in-time cutoff governing a bound Session.
 * @param sessionId - Session identifier.
 * @returns the active frame's `asOf` date, or `undefined` when unbound or unbounded.
 */
activeCutoffForSession(sessionId: SessionId): string | undefined

/**
 * Inject the active frame's `asOf` cutoff into an Agent as logged context via `agent.inject()`.
 * Uses existing Session inbox events and requires no new Session event type.
 * @param agent - live Agent being activated.
 * @param campaignId - campaign whose active `frame.asOf` should be injected.
 * @returns `true` when cutoff context was injected, `false` when the active frame has no `asOf`.
 */
injectCutoffContext(agent: Agent, campaignId: CampaignId): boolean

/**
 * Assemble a `release-package` node for a campaign, collecting non-retracted verified claims,
 * building optional arXiv and clean reproduction repository bundles, emitting a validated RO-Crate 1.2
 * descriptor, and adding an explicit point-in-time disclosure when `frame.asOf` is set.
 * @param input - campaign, optional title/target, optional arXiv/repro inputs, and requesting actor.
 * @returns the release-package node, claim lists, cutoff disclosure, canonical digest, manifest, and built bundles.
 */
packageCampaign(input: PackageCampaignInput): Promise<PackageCampaignResult>

/**
 * Upload an assembled `release-package` node to an allowed external target (`arxiv`, `github`, `huggingface`,
 * `openreview`, or `zenodo`) ONLY after verifying explicit human `publish` approval bound to the package digest
 * and an owner-granted non-ambient credential.
 * @param input - campaign id, `release-package` node id, target, human publish approval, and credential grant.
 * @returns durable upload receipt (without secrets) and updated package node id.
 * @throws ResearchLoopError `RESEARCH_LOOP_PUBLISH_UNAPPROVED`, `RESEARCH_LOOP_CREDENTIAL_DENIED`,
 * or `RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED`.
 */
uploadReleasePackage(input: UploadReleasePackageInput): Promise<UploadReleasePackageResult>

/**
 * Emit deterministic `generated/*.tex` LaTeX macro definitions (`\newcommand{\claim...}{...}`) and table fragments
 * directly from verified `ctx.evidence` claims, tagging each macro with its `ClaimId` and `RunId` and refusing
 * unverified, contradicted, missing, or retracted claims.
 * @param input - macro bindings, optional table specs, output directory, and optional file write settings.
 * @returns generated `.tex` files, verified entries, `claimsMap` for `latex-claim-consistency`, and written paths.
 */
generateManuscriptMacros(input: GenerateManuscriptMacrosInput): Promise<GenerateManuscriptMacrosResult>

/**
 * Execute the multi-stage manuscript build, verification (`latex-compile-log`, `latex-claim-consistency`),
 * page-by-page visual inspection (`render('pdf-page')` + `look`), and four-reviewer polish loop, recording
 * every finding as durable `review` nodes in the campaign graph and stopping once thresholds pass or
 * `polishMaxRounds` is reached.
 * @param input - campaign, manuscript entrypoint and sources, generated macros, claims map, venue, and execution context.
 * @returns per-round reports, created `review` node ids, and final pass/stop verdict.
 */
runManuscriptPolishLoop(input: RunManuscriptPolishLoopInput): Promise<RunManuscriptPolishLoopResult>
```

Types: [Agent](core.md) · [SessionId](core.md)

Source: [`packages/experimental/research-loop/src/types.ts`](../../packages/experimental/research-loop/src/types.ts)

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

<a id="ctxscienceconnectors--scienceconnectorsservice"></a>

### `ctx.scienceConnectors` — `ScienceConnectorsService`

Unified read-only service over all eight scientific connectors.

```ts cordis-catalog
/**
 * Search an NCBI Entrez database (`nuccore`, `protein`, `gene`, `pubmed`, etc.).
 * @param request - database name, search term, optional limit and abort signal.
 * @returns total hit count, UIDs, and evidence descriptor.
 */
ncbiSearch(request: { readonly db: string readonly term: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<NcbiSearchResult>

/**
 * Fetch a document summary from NCBI Entrez.
 * @param request - database name, UID/accession, and optional abort signal.
 * @returns summary metadata and evidence descriptor.
 */
ncbiSummary(request: { readonly db: string readonly id: string readonly signal?: AbortSignal | undefined }): Promise<NcbiSummaryResult>

/**
 * Fetch a FASTA sequence from NCBI Entrez and compute its canonical SHA-256 hash.
 * @param request - sequence database (`nuccore` or `protein`), accession/UID, and optional signal.
 * @returns parsed sequence, SHA-256 hash, and evidence descriptor.
 */
ncbiSequence(request: { readonly db: 'nuccore' | 'protein' readonly id: string readonly signal?: AbortSignal | undefined }): Promise<NcbiSequenceResult>

/**
 * Search UniProtKB entries.
 * @param request - UniProt query string, optional limit and abort signal.
 * @returns compact hits and evidence descriptor.
 */
uniprotSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<UniProtSearchResult>

/**
 * Fetch one UniProtKB entry and compute its canonical amino acid sequence SHA-256 hash.
 * @param request - UniProt accession and optional signal.
 * @returns protein entry, sequence SHA-256, and evidence descriptor.
 */
uniprotEntry(request: { readonly accession: string readonly signal?: AbortSignal | undefined }): Promise<UniProtEntryResult>

/**
 * Fetch metadata for one RCSB PDB structure entry.
 * @param request - PDB identifier and optional signal.
 * @returns structure metadata and evidence descriptor.
 */
pdbEntry(request: { readonly pdbId: string readonly signal?: AbortSignal | undefined }): Promise<PdbEntryResult>

/**
 * Fetch an mmCIF or PDB structure coordinate file from RCSB PDB and compute its SHA-256 hash.
 * @param request - PDB identifier, format (`cif` default or `pdb`), and optional signal.
 * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
 */
pdbStructure(request: { readonly pdbId: string readonly format?: 'cif' | 'pdb' | undefined readonly signal?: AbortSignal | undefined }): Promise<PdbStructureResult>

/**
 * Fetch AlphaFold DB prediction metadata for a UniProt accession.
 * @param request - UniProt accession and optional signal.
 * @returns model metadata, download URLs, sequence SHA-256 if available, and evidence descriptor.
 */
alphafoldPrediction(request: { readonly uniprotAccession: string readonly signal?: AbortSignal | undefined }): Promise<AlphaFoldPredictionResult>

/**
 * Download the predicted AlphaFold DB structure file (`cif` or `pdb`) and compute its SHA-256 hash.
 * @param request - UniProt accession, format (`cif` default or `pdb`), and optional signal.
 * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
 */
alphafoldStructure(request: { readonly uniprotAccession: string readonly format?: 'cif' | 'pdb' | undefined readonly signal?: AbortSignal | undefined }): Promise<AlphaFoldStructureResult>

/**
 * Search molecules in ChEMBL.
 * @param request - query string, optional limit and signal.
 * @returns matching molecules with structure hashes and evidence descriptor.
 */
chemblSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ChemblSearchResult>

/**
 * Fetch one molecule record from ChEMBL by identifier.
 * @param request - ChEMBL id and optional signal.
 * @returns molecule metadata, canonical SMILES SHA-256, and evidence descriptor.
 */
chemblMolecule(request: { readonly chemblId: string readonly signal?: AbortSignal | undefined }): Promise<ChemblMoleculeResult>

/**
 * Search biological pathways in Reactome.
 * @param request - query string, optional species filter, limit, and signal.
 * @returns matching pathways and evidence descriptor.
 */
reactomeSearch(request: { readonly query: string readonly species?: string | undefined readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ReactomeSearchResult>

/**
 * Fetch one Reactome pathway record by stable identifier.
 * @param request - Reactome stable identifier and optional signal.
 * @returns pathway details and evidence descriptor.
 */
reactomePathway(request: { readonly stId: string readonly signal?: AbortSignal | undefined }): Promise<ReactomePathwayResult>

/**
 * Search studies in ClinicalTrials.gov API v2.
 * @param request - search query, optional limit and signal.
 * @returns matching studies and evidence descriptor.
 */
clinicalTrialsSearch(request: { readonly query: string readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<ClinicalTrialSearchResult>

/**
 * Fetch one study record from ClinicalTrials.gov API v2 by NCT identifier.
 * @param request - NCT id and optional signal.
 * @returns study details and evidence descriptor.
 */
clinicalTrialsStudy(request: { readonly nctId: string readonly signal?: AbortSignal | undefined }): Promise<ClinicalTrialStudyResult>

/**
 * List accessible Galaxy histories (read-only).
 * @param request - optional limit and signal.
 * @returns history summaries and evidence descriptor.
 */
galaxyHistories(request?: { readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<GalaxyHistoriesResult>

/**
 * List or filter available Galaxy tools (read-only).
 * @param request - optional query filter, limit, and signal.
 * @returns tool summaries and evidence descriptor.
 */
galaxyTools(request?: { readonly query?: string | undefined readonly limit?: number | undefined readonly signal?: AbortSignal | undefined }): Promise<GalaxyToolsResult>

/**
 * Fetch read-only metadata for a Galaxy dataset and record its SHA-256 content hash.
 * @param request - Galaxy dataset id and optional signal.
 * @returns dataset metadata, content hash, and evidence descriptor.
 */
galaxyDataset(request: { readonly datasetId: string readonly signal?: AbortSignal | undefined }): Promise<GalaxyDatasetResult>

/**
 * Fetch read-only metadata for a Galaxy workflow.
 * @param request - Galaxy workflow id and optional signal.
 * @returns workflow summary and evidence descriptor.
 */
galaxyWorkflow(request: { readonly workflowId: string readonly signal?: AbortSignal | undefined }): Promise<GalaxyWorkflowResult>

/**
 * Abort all in-flight connector requests and prevent future calls.
 * @returns resolution once active requests have been signaled.
 */
dispose(): Promise<void>
```

Source: [`packages/experimental/pack-science/src/types.ts`](../../packages/experimental/pack-science/src/types.ts)
<!-- END GENERATED cordis-surface -->
