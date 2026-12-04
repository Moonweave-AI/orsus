---
description: "Polite-pool scholarly metadata client for ten sources with per-source rate limits, backoff, a scholar_cache storage domain, ctx.scholar, and an MCP stdio server."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-scholar

English | [中文](README.zh.md)

## Summary

Searches and looks up scholarly records in OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC, PubMed, OpenReview, DBLP, Hugging Face papers, and Unpaywall through one normalized record. Each source has its own request spacing, retries on `429` and `503` honor `Retry-After`, and responses are cached in the `scholar_cache` storage domain. The same operations run as `ctx.scholar` and as an MCP stdio server that an environment can launch. Choose it when agents need citable metadata, open-access locations, or arXiv source archives without API keys.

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

Choose this package when work needs bibliographic records, open-access links, or arXiv source files from public APIs. Mount `@moonweaveai/dsh-storage-domain` before loading the plugin. The required `contact` email goes into each request's `User-Agent` so polite pools can reach you; it has no default.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-scholar'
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
| `requestTimeoutMs`, `maxResponseBytes`, `maxArchiveBytes`, `maxRedirects` | `30000`, 5 MiB, 50 MiB, `3` | Per-request limits. |
| `maxRetries`, `baseBackoffMs`, `maxBackoffMs` | `3`, `1000`, `60000` | Retry policy for `429` and `503`. |
| `cacheTtlMs`, `cacheMaxEntries` | 24 h, `5000` | Cache lifetime and size; a zero TTL disables caching. |
| `defaultLimit`, `maxLimit` | `10`, `50` | Result counts per search. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-scholar) lists every accepted field. A missing or malformed `contact`, an unknown key or source, and inconsistent limits fail at load.

### Calling the service

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-scholar'

declare const ctx: Context

const found = await ctx.scholar.search({ source: 'openalex', query: 'retrieval augmented generation', limit: 5 })
const paper = await ctx.scholar.lookup({ source: 'crossref', id: '10.1000/example' })
const location = await ctx.scholar.openAccess({ doi: '10.1000/example' })
```

### Launching the MCP server in an environment

```yaml
- name: '@moonweaveai/dsh-mcp-client'
  config:
    servers:
      scholar:
        command: node
        args: ['/opt/dsh/scholar/lib/mcp-server.js']
        env:
          DSH_SCHOLAR_MCP_CONFIG: '{"contact":"researcher@example.org"}'
        placement: environment
```

The server reads its configuration from `DSH_SCHOLAR_MCP_CONFIG`, a JSON object checked by the same `Config`. The `mcp-client` entry treats `env` values as secrets.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each source has an adapter that builds URLs and parses the response with zod into `ScholarPaper`. A per-source gate spaces requests first-in first-out; after a `429` or `503` the gate holds until `Retry-After` or exponential backoff elapses. The cache key is `<source>|<operation>|sha256(fields)`. The transport allows only `https`, follows redirects only to a source's allowed hosts, and caps response bytes. See the [subsystem page](../../../docs/subsystems/scholar.md) for operations, errors, and the generated API.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.scholar`: operations, cache use, cutoff |
| [`src/fetcher.ts`](src/fetcher.ts) | Per-source gate, retry, `User-Agent` |
| [`src/transport.ts`](src/transport.ts) | Fetch-based transport with limits |
| [`src/cache.ts`](src/cache.ts), [`src/schema.ts`](src/schema.ts) | Response cache and `scholar_cache` domain |
| [`src/sources/`](src/sources/) | One adapter per source |
| [`src/mcp-server.ts`](src/mcp-server.ts) | MCP stdio server |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Scholar subsystem](../../../docs/subsystems/scholar.md): sources, record fields, rate limits, cache, errors, and the generated `ctx.scholar` Cordis API reference.

<a id="model-experience"></a>
## Model Experience

### Scholar service

#### What the model sees

The plugin registers no prompt text and no model tools. When an MCP server entry launches `lib/mcp-server.js`, the model sees four read-only tools named `mcp__<serverName>__scholar_search`, `scholar_lookup`, `scholar_open_access`, and `scholar_daily_papers`. Failures return `<code>: <message>` without credentials or Host paths.

#### Token effect

None from the plugin. Each MCP tool adds its schema to the tool list once the server is configured.

#### KV Cache effect

The plugin appends or modifies no system prompt or prior Session messages. Adding the MCP server changes the tool list, as any MCP server does.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No API keys.** Only anonymous polite-pool access is supported; sources that need a key are not reachable.
- **No archive download over MCP.** `arxivSource` returns bytes through `ctx.scholar` only.
- **PubMed records have no abstract.** The summary endpoint carries none.
- **DBLP has no lookup.** Only search is available.
- **Publication-date filtering is client-side.** A cutoff drops records after the response arrives and may return fewer than `limit`.
- **Proxy handling.** The runtime fetch follows the launcher proxy policy; an environment that forces a proxy needs `NODE_USE_ENV_PROXY`.
- **Memory cache outside a Host.** The MCP server keeps its cache in memory for the process lifetime.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
