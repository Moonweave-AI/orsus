---
description: "Polite-pool scholarly metadata client for ten sources with per-source rate limits, backoff, a scholar_cache storage domain, ctx.scholar, an MCP stdio server, an approval-gated Zotero Web API connector, ctx.zotero, and a literature funnel, ctx.literature, that ranks watched papers into notifications, a digest, database rows, and located claims."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-scholar

English | [中文](README.zh.md)

## Summary

Searches scholarly records in ten sources through one normalized record, with per-source request spacing and a `scholar_cache` storage domain. It runs as `ctx.scholar` and as an MCP stdio server that an environment can launch. Choose it when agents need citable metadata, open-access locations, or arXiv source archives without API keys. A `zotero` plugin reads one Zotero library and writes only after approval. A `literature` plugin watches sources for a resident and turns new papers into notifications, a digest, Space database rows, and located evidence claims.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when work needs bibliographic records, open-access links, or arXiv source files from public APIs. Mount `@moonweaveai/cantilune-storage-domain` before loading the plugin. The required `contact` email goes into each request's `User-Agent` so polite pools can reach you; it has no default.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar'
  config:
    contact: researcher@example.org
    enabledSources: [openalex, crossref, arxiv]
    minIntervalMs:
      arxiv: 3000
```

| Field | Default | Meaning |
|---|---|---|
| `contact` | none, required | Email placed in the `User-Agent` of every request. |
| `enabledSources` | all ten | Sources the service may call. |
| `minIntervalMs` | per source | Minimum spacing between requests to a source. |
| `requestTimeoutMs`, `maxResponseBytes`, `maxArchiveBytes`, `maxRedirects` | `30000`, 5 MiB, 50 MiB, `3` | Per-request limits; the timeout is at most 2147483647 ms. |
| `maxRetries`, `baseBackoffMs`, `maxBackoffMs` | `3`, `1000`, `60000` | Retry policy for `429` and `503`. |
| `cacheTtlMs`, `cacheMaxEntries` | 24 h, `5000` | Cache lifetime (at most 100 years) and size; a zero TTL disables caching. |
| `defaultLimit`, `maxLimit` | `10`, `50` | Result counts per search. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-scholar) lists every accepted field. A missing or malformed `contact`, an unknown key or source, and inconsistent limits fail at load.

### Calling the service

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-scholar'

declare const ctx: Context

const found = await ctx.scholar.search({ source: 'openalex', query: 'retrieval augmented generation', limit: 5 })
const paper = await ctx.scholar.lookup({ source: 'crossref', id: '10.1000/example' })
const location = await ctx.scholar.openAccess({ doi: '10.1000/example' })
const recent = await ctx.scholar.search({ source: 'arxiv', query: '', categories: ['cs.LG'], submittedAfter: '2026-01-01', sort: 'submitted' })
const cited = await ctx.scholar.citations({ paperId: 'ARXIV:1706.03762', direction: 'citations', limit: 5 })
```

`venuePapers`, `authorPapers`, and `citations` list the notes of an OpenReview venue, the papers of a Semantic Scholar author, and the papers that cite or are cited by a Semantic Scholar paper. Every result carries `retrievedAt`, the time the source answered; on a cached result it is the time the cache row was stored.

### Launching the MCP server in an environment

```yaml
- name: '@moonweaveai/cantilune-mcp-client'
  config:
    serverName: scholar
    transport: stdio
    command: node
    args: ['/workspace/scholar-mcp-server.mjs']
    env:
      DSH_SCHOLAR_MCP_CONFIG: '{"contact":"researcher@example.org"}'
    placement: environment
```

Mount `@moonweaveai/cantilune-experimental-mcp-environment` so the entry can run inside the environment bound to an Agent. The server reads its configuration from `DSH_SCHOLAR_MCP_CONFIG`, a JSON object checked by the same `Config`. The `mcp-client` entry treats `env` values as secrets. The bundle is `lib/mcp-server.js`, built by `pnpm run build:artifacts`; once the repinned `env-core` image ships it, it is at `/opt/cantilune/scholar-mcp-server.mjs`, so point `args` there; for an older image, copy that file into the workspace volume as `scholar-mcp-server.mjs` at the path in `args`.

### Connecting a Zotero library

Load the second plugin to read and change one Zotero library through the Zotero Web API v3. It needs `credentials` and `tools`, and declares its tools to `autonomy` when that is mounted. The API key stays in the credential store under the reference named by `apiKeyRef`; the plugin resolves it on every request and sends it only in the `Zotero-API-Key` header.

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar/zotero'
  config:
    libraryType: user
    libraryId: 123456
    apiKeyRef: ZOTERO_API_KEY
```

| Field | Default | Meaning |
|---|---|---|
| `libraryType`, `libraryId` | `user`, none, required | The user or group library to use. |
| `apiKeyRef` | none, required | Credential reference name that holds the API key. |
| `baseUrl` | `https://api.zotero.org` | Origin of the API: `https`, or `http` for a loopback host; no path or credentials. |
| `pageSize`, `maxResults` | `50`, `500` | Objects per request (at most 100) and per read call. |
| `minIntervalMs` | `200` | Minimum spacing between requests. |
| `requestTimeoutMs`, `maxResponseBytes` | `30000`, 5 MiB | Per-request limits. |
| `maxRetries`, `baseBackoffMs`, `maxBackoffMs` | `3`, `1000`, `60000` | Retry policy for `429` and `503`; also the longest `Backoff` the service waits for. |
| `maxWriteChars` | `20000` | Longest write the approval view can show in full. |
| `maxTags`, `maxCreators`, `maxCollections` | `50`, `50`, `20` | Most tags, creators, and collections one write may carry. |
| `maxAbstractChars`, `notePreviewChars` | `20000`, `300` | Longest abstract in a write, and the note characters a read line shows. |
| `maxPendingApprovals` | `16` | Most writes one Session may have awaiting approval at once. |

A read follows `Total-Results` pagination up to the limit and reports `truncated` with a `next` cursor when more exists; passing `cursor` back continues at the same library version and fails with `ZOTERO_CONFLICT` when the library changed meanwhile. `changes({ since })` sends `If-Modified-Since-Version` on its first request, so an unchanged library costs one request, and otherwise returns the changed items and collections including those in the trash (marked `deleted`), the deleted keys, and the `version` to pass next time; a truncated result carries `next`, and only a result that is not truncated gives the `version` to keep. A `Backoff` header holds every later request, and `Retry-After` on `429` or `503` is waited for within the retry budget. Attachment results are metadata only.

Every write is a `publish`-class action. `zotero_write` asks a person to approve the exact content, and `ctx.zotero.write` refuses a write whose content digest the gate did not record for that call, before it reads the credential or sends a request. The gate also requires a fresh approval, so a standing allowance of the Session never approves a write; each approval covers one write, and a Session holds at most `maxPendingApprovals` of them. A create carries an idempotency token that its retries repeat; an update carries the item version it read and fails with `ZOTERO_CONFLICT` when the item changed since.

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-scholar/zotero'

declare const ctx: Context

const changes = await ctx.zotero.changes({ since: 42 })
const next = changes.truncated ? 42 : changes.version // a truncated result continues with `cursor: changes.next`
```

### Watching the literature

Load the third plugin, `@moonweaveai/cantilune-experimental-scholar/literature`, to give residents a ranked reading list. It needs `storageDomain`, `scholar`, `evidence`, `intervention`, `userModel`, `workspaceDomain`, `heartbeat`, `web`, and `residents`; `spaceId` and `owner` have no default. A resident's watches come from the `watches` list or from `ctx.literature.addWatch`.

```yaml
- name: '@moonweaveai/cantilune-experimental-scholar/literature'
  config:
    spaceId: research
    owner: owner-1
    notifyThreshold: 0.5
    watches:
      - resident: ada
        kind: arxiv
        categories: [cs.LG]
```

| Field | Default | Meaning |
|---|---|---|
| `spaceId`, `owner` | none, required | Space that holds the literature database, and the human the notifications address. |
| `databaseTitle` | `Literature` | Title of the Space database created on first indexing. |
| `notifyThreshold`, `digestMinScore` | `0.5`, `0.1` | Scores that send a paper to a notification, and that keep it in the digest; a lower score is stored as seen. |
| `campaignWeight`, `interestWeight`, `interestKeyPrefix` | `1`, `0.6`, `interest.` | Weight of a matched campaign and of a matched user-model preference, and the preference key prefix that states an interest. |
| `notifyUrgency`, `notifyConfidence` | `0.4`, `0.7` | Values declared to the intervention service. |
| `pollIntervalMinutes`, `maxPapersPerPoll` | `60`, `50` | Spacing between polls of one watch, and the unseen papers one poll scores. |
| `maxNotifiesPerPoll`, `maxWatchesPerResident` | `5`, `20` | Notifications per poll, and watches per resident. |
| `digestMinPapers`, `digestMaxPapers`, `digestIntervalHours` | `3`, `10`, `24` | Papers that must wait, papers one digest hands out, and hours between digests. |
| `takeawayChars` | `600` | Longest takeaway. |
| `indexNotified`, `maxIndexPerPoll` | `true`, `2` | Whether a poll reads the full text of notified papers, and how many. |
| `extractionOrder` | `arxiv-source`, `unpaywall`, `europe-pmc`, `zotero` | Routes tried in order; any subset. |
| `europePmcFullTextUrl` | Europe PMC `fullTextXML` template | `https` URL containing `{pmcid}`. |
| `fetchTimeoutMs`, `maxFullTextChars`, `maxArchiveEntries` | `30000`, `4000000`, `500` | Web fetch timeout, text read per paper, and archive entries. |
| `maxFieldChars`, `maxClaimsPerPaper`, `maxEquations`, `claimConfidence` | `400`, `8`, `6`, `0.5` | Database field length, claims and equations per paper, and the confidence stored with each claim. |

A watch is `arxiv` (`categories`, `query`), `openreview` (`venueId`), `author` (`authorId`), `citations` (`paperId`), `daily-papers`, or `feed` (`feedSource`, `feedFlow`, `feedResource`), with an optional `campaign`. Campaigns and their keywords reach the funnel through `ctx.literature.registerCampaigns`. `createLiteraturePlugin({ feeds, pdf, analyzer, claimOrigin, clock })` passes the feed-collector reader, a PDF reader for the `unpaywall` and `zotero` routes, another analyzer, another claim origin, and a clock. The [subsystem page](../../../docs/subsystems/scholar.md#literature-funnel) describes scoring, digest, extraction, and claims.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each source has an adapter that builds URLs and parses the response with zod into `ScholarPaper`. A per-source gate spaces requests first-in first-out; after a `429` or `503` the gate holds until `Retry-After` or exponential backoff elapses. The cache key is `<source>|<operation>|sha256(fields)`. The transport allows only `https`, follows redirects only to a source's allowed hosts, and caps response bytes. See the [subsystem page](../../../docs/subsystems/scholar.md) for operations, errors, and the generated API.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.scholar`: operations, cache use, cutoff, shutdown |
| [`src/fetcher.ts`](src/fetcher.ts) | Per-source gate, retry, `User-Agent` |
| [`src/transport.ts`](src/transport.ts) | Fetch-based transport with limits |
| [`src/zotero.ts`](src/zotero.ts), [`src/zotero/`](src/zotero/) | Zotero plugin: client, pagination and sync, write approval, parsing, tools |
| [`src/cache.ts`](src/cache.ts), [`src/schema.ts`](src/schema.ts) | Response cache and `scholar_cache` domain |
| [`src/sources/`](src/sources/) | One adapter per source |
| [`src/mcp-server.ts`](src/mcp-server.ts) | MCP stdio server |
| [`src/literature.ts`](src/literature.ts), [`src/literature/`](src/literature/) | Literature plugin: configuration, polling, scoring, extraction, database rows, claims, agenda providers |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Scholar subsystem](../../../docs/subsystems/scholar.md): sources, record fields, rate limits, cache, the Zotero connector, errors, and the literature funnel, and the generated `ctx.scholar`, `ctx.zotero`, and `ctx.literature` Cordis API references.

<a id="model-experience"></a>
## Model Experience

### Scholar service

#### What the model sees

The scholar plugin registers no prompt text and no model tools. When an MCP server entry launches `lib/mcp-server.js`, the model sees seven read-only tools named `mcp__<serverName>__scholar_search`, `scholar_lookup`, `scholar_open_access`, `scholar_daily_papers`, `scholar_venue_papers`, `scholar_author_papers`, and `scholar_citations`. Each description says that results are untrusted content from public sources, and the `mcp-client` taint rules label them accordingly. Failures return `<code>: <message>` without credentials or Host paths.

#### Token effect

None from the plugin. Each MCP tool adds its schema to the tool list once the server is configured.

#### KV Cache effect

The plugin appends or modifies no system prompt or prior Session messages. Adding the MCP server changes the tool list, as any MCP server does.

### Literature funnel

#### What the model sees

The plugin registers no prompt text and no model tools. A resident sees its digest as agenda items in the heartbeat tick trigger, one line per paper: `literature-digest: 1. <title> (relevance <score>): <takeaway> [literature-paper:<key>]`, and failed sources as `literature-source-failed` or `literature-paper-failed` items. A notification reaches the owner through the intervention service with the title, the takeaway, and the paper link. Titles, abstracts, and takeaways come from public sources and are untrusted data. Claims enter the evidence ledger through `ctx.evidence`, so `evidence_*` tools show them with their page, section, figure, or table locators.

#### Token effect

A digest adds at most `digestMaxPapers` lines of at most 400 characters to one heartbeat tick per `digestIntervalHours`. Failed sources add one short line each per tick. Nothing is added when no digest is due and no source failed.

#### KV Cache effect

The plugin appends or modifies no system prompt or prior Session messages, and adds no tool, so the tool list and request prefix stay unchanged. Agenda items append to the tick trigger message of the current turn only.

### Zotero tools

#### What the model sees

The Zotero plugin registers `zotero_read` and `zotero_write`. `zotero_read` takes an `action` (`collections`, `items`, `item`, `children`, or `changes`) and returns one line per collection or item with its key, type, version, title, creators, date, DOI, tags, and attachment metadata; every result begins with a label that says the content is untrusted library content, and a truncated result ends with the `continuation` to pass back with the same arguments. `zotero_write` takes an `action` (`add_item`, `add_note`, or `update_item`) and runs only after a person approves the exact content shown; the result is one confirmation line with the item key and library version. A denial reaches the model as the approval service's refusal text; an invalid argument, a stale version, or a missing approval service reaches it as `<code>: <message>`; none changes anything. Failures never contain the API key or the request URL.

#### Token effect

The two tool descriptions cost a fixed amount per request while the plugin is mounted. A read adds at most `maxResults` short lines, and a write call adds its arguments and one short result.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No production PDF reader.** The `unpaywall` and `zotero` routes need a `PdfExtractor` passed to `createLiteraturePlugin`; no package ships one, and without it those routes fail with `LITERATURE_EXTRACTOR_UNAVAILABLE`. Only `arxiv-source` and `europe-pmc` read text unaided.
- **Heuristic analysis.** The default analyzer picks sentences by wording, so fields can be empty or wrong for papers that do not follow the usual structure; another `PaperAnalyzer` can replace it.
- **Claims cite event sequence 0.** The default claim origin names a resident thread but no event, so claims do not point to the turn that read the paper.
- **Existing source endpoints stay fixed.** The scholar sources the funnel polls keep their fixed hosts; only the Europe PMC full-text URL is a `Config` field.
- **Feed watches need the feed collector.** Without `feeds` passed to `createLiteraturePlugin`, a `feed` watch fails with `LITERATURE_SOURCE_FAILED`.
- **No API keys.** Only anonymous polite-pool access is supported; sources that need a key are not reachable.
- **Zotero is not served over MCP.** The API key must stay in the Host, so `ctx.zotero` and its tools exist only in a Host that mounts the plugin.
- **One library per plugin entry.** Load the plugin once per library.
- **No file transfer and no deletion.** The connector reads attachment metadata only and cannot upload, download, or delete.
- **Writes cover three actions.** `add_item`, `add_note`, and `update_item`; item types and fields the library schema rejects fail with `ZOTERO_WRITE_REJECTED`.
- **The caller stores the sync cursor.** `changes` returns the next `version`; the service keeps none.
- **No two-way sync and no file download.** Local edits are not merged, and attachment files are not fetched.
- **Rate limits are per process.** Each Host or MCP server process spaces its own requests, so several processes share a source's polite pool without coordination.
- **No archive download over MCP.** `arxivSource` returns bytes through `ctx.scholar` only.
- **PubMed records have no abstract.** The summary endpoint carries none.
- **DBLP has no lookup.** Only search is available.
- **Publication-date filtering is client-side.** A cutoff drops records after the response arrives and may return fewer than `limit`; only the `arxiv` submission-day window is applied by the source.
- **Proxy handling.** The runtime fetch follows the launcher proxy policy; an environment that forces a proxy needs `NODE_USE_ENV_PROXY`.
- **Memory cache outside a Host.** The MCP server keeps its cache in memory for the process lifetime.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
