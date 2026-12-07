---
description: "The SearXNG search provider for ctx.web: one JSON search request becomes citeable sources."
kind: "package-reference"
---

# @moonweaveai/cantilune-web-search-searxng

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-searxng`, the harness searches the web through a SearXNG instance and gets citeable sources. This is the shipped search backend. Choose it when a deployment runs SearXNG and has enabled `json` under `search.formats`. The provider sends no API key. The model-facing `web_search` tool lives in `dsh-tool-web`.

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

Mount the provider in a composition that already loads the web service and pin `searchProvider: searxng`. A blank `baseURL` uses `http://127.0.0.1:8080`.

### When to choose it

Choose this backend when search should call a SearXNG instance instead of a vendor search API. The provider is unavailable when `baseURL` does not parse. A search fails when that instance is unreachable or does not serve `format=json`.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-web'
  config:
    searchProvider: searxng
- name: '@moonweaveai/cantilune-web-search-searxng'
```

| Field | Default | Meaning |
|---|---|---|
| `baseURL` | `http://127.0.0.1:8080` | Instance origin. `/search` is appended. Blank restores the default |

The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-web-search-searxng) is the exhaustive source for every accepted field and its JSDoc.

### What a search returns

Each result with a URL maps to a `WebSearchSource`: `url`, `title`, SearXNG `content` as `snippet`, and `publishedDate` as `publishedAt`. Direct answers, when the instance returns them, become `content`. The web service enforces `maxResults`. The provider marks the result as partial when the instance reports upstream engine failures.

### Failures and recovery

Provider failures surface as `WebError` `WEB_PROVIDER_ERROR`. An aborted request surfaces as `WEB_ABORTED`. HTTP redirects are rejected before the `Location` target is contacted. An HTTP 403 tells the model that the instance must enable `json` under `search.formats`, and names Plugins > Web search as the place to change `baseURL`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`search()` sends `GET {baseURL}/search?q=&format=json` with `redirect: 'error'`. The base URL is read at each search, so a saved settings change applies to the next call. With explicit engine names, the provider checks them against `GET /config` before sending the query and rejects results from other engines.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web subsystem](../../../docs/subsystems/web.md) — the search request and result vocabulary.
- [Web package map](../README.md) — the web family and each role.
- [dsh-web](../web/README.md) — the web service this provider registers into.
- [dsh-tool-web](../tool-web/README.md) — the model-facing `web_search` tool.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-web`, which renders this provider's sources and any direct answers, or its `SearXNG search aborted` and endpoint failures, under the consumer's error wrapper.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The instance must enable JSON** — `format=json` returns HTTP 403 until `search.formats` includes `json`.
- **SearXNG does not own the web index** — result coverage is whatever engines that instance has configured.
- **A result without a URL is dropped** — the seam cannot cite it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
