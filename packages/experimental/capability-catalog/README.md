---
description: "Capability catalog: one ranked index of plugin market entries, allow-listed MCP registry servers, skills, environment images, and domain packs, with per-source reports and a shared scheduled refresh."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-capability-catalog

English | [中文](README.zh.md)

## Summary

Provides `ctx.capabilities`, an index of what an agent could install or enable: plugin market entries, MCP registry servers on a curated allow list, skills, environment images, and domain packs. Each source is a registered provider; a failing source is reported on its own and never empties the others. Entries are ranked by text relevance, bench verdicts, and publisher trust, and the index refreshes on a schedule and on demand. The package registers no model tools: `capability_find` and `capability_request` read this service in a later work package.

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

Mount this plugin on a deployment where agents or people should discover a capability that is not installed yet. The sources mount by themselves: the plugin market source when `ctx.pluginMarket` exists, the skill source for `ctx.skills`, the image source for `ctx.environmentImages`, the registry source when `registry` is configured, and the pack source when `packs` lists a directory.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-capability-catalog'
  config:
    refreshIntervalSeconds: 3600
    registry:
      url: https://registry.modelcontextprotocol.io
      allow:
        - io.github.owner/server
    packs:
      - /abs/path/to/packages/experimental/pack-finance
    trust:
      publishers:
        cantilune: official
        acme: verified
```

| Field | Default | Meaning |
|---|---|---|
| `refreshIntervalSeconds` | `3600` | Seconds between scheduled refreshes. The timer belongs to the plugin and is cleared on teardown. |
| `sourceTimeoutSeconds` | `30` | Seconds one source read may last before the catalog aborts it and reports `CAPABILITY_SOURCE_TIMEOUT`. |
| `registry.url` | none | Base URL of the MCP registry, `https`, without credentials, query, or fragment. Absent `registry` leaves the registry out. |
| `registry.allow` | required with `registry` | Server names allowed into the catalog, for example `io.github.owner/server`. An empty list fails at load; other servers are ignored without validation. |
| `registry.pageSize`, `registry.maxPages`, `registry.maxBytes` | `100`, `50`, `4194304` | Servers per request, most pages one read follows, and largest accepted page body. |
| `packs` | `[]` | Absolute pack package directories (`packages/experimental/pack-<name>`). |
| `trust.publishers` | `cantilune` and `moonweaveai` are `official` | Trust level per publisher name: `official`, `verified`, `listed`, or `unknown`. |
| `trust.defaultLevel` | `unknown` | Level of a publisher that is not listed. |
| `trust.weights` | `1`, `0.75`, `0.4`, `0` | Score contribution of each level, in the order above; a level never weighs more than a more trusted one. |
| `ranking` | `0.6`, `0.2`, `0.2` | Weights of `relevance`, `evaluator`, and `trust` in the score. They must not all be zero. |

Unknown keys, a registry URL that is not `https` or carries credentials, an empty or repeated allow list, a relative or repeated pack directory, trust weights that rise toward `unknown`, and all-zero ranking weights fail at load before anything registers.

### Searching and reading

```ts
import type { Context } from '@moonweaveai/cordis'
import { CapabilityEntryId } from '@moonweaveai/dsh-experimental-capability-catalog'

declare const ctx: Context

await ctx.capabilities.refresh() // optional: the index refreshes on its own
const [best] = ctx.capabilities.find({ text: 'github issues', kind: 'mcp-server', limit: 5 })
const entry = ctx.capabilities.require(CapabilityEntryId('mcp-server:io.github.owner/server@1.2.0'))
const sources = ctx.capabilities.snapshot().reports // one report per source: status, entries, rejected items, failure
```

`find` returns `{ entry, score, relevance, trust }`, best first. `get` answers `undefined` and `require` throws `CAPABILITY_NOT_FOUND` for an unknown id.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Entries.** An entry holds `id` (`<kind>:<name>@<version>`, branded `CapabilityEntryId`), `kind` (`plugin`, `mcp-server`, `skill`, `environment-image`, `pack`), `name`, `description`, `publisher`, `version`, `digest`, `permissions`, `network`, `credentials`, `costNotes`, and `evaluator` when bench judged the entry. `description` is an addition to the design record, which has no text for relevance to match. `digest` is `undefined` when the source does not pin the content; consumers must treat that as unpinned. `permissions` are tags such as `effect:write`, `secrets`, `tool:Bash`, `transport:stdio`, `runs-in-environment`, `unverified`, and `undeclared`; `credentials` hold names, never values.

**Sources.** A source is `{ name, read(signal) }` registered with `registerSource()`, which returns the disposer; the plugin registers its own through `ctx.effect()`. The plugin market source pages through every configured index of `ctx.pluginMarket` and keeps each plugin's default version; the declared permissions count as verified only when the market verified the publisher signature. The registry source lists `/v0/servers?version=latest` page by page through an injectable transport, keeps allow-listed names, and stops once it has seen all of them. The skill source reads `ctx.skills.snapshot()`, so local, plugin-embedded, and registry skills all arrive through the skill registry's providers and third-party skills carry their publisher, version, and digest. The image source reads `ctx.environmentImages.list()`. The pack source reads `package.json` and `eval/manifest.json` of each directory and takes the latest finished bench run of the pack's suite and version through `ctx.bench`, judged by the pack's thresholds.

**Failures per source.** A read that fails as a whole becomes a `SourceReport` with a typed `CAPABILITY_SOURCE_*` code and a message in English and Chinese that names the source and says that its last good entries stay in use. Items a source cannot use are rejected one by one with a reason that never quotes the offending value: a registry server with a malformed record, a deprecated server, a pack directory without a readable manifest, a plugin without a compatible version. Raw error text of unexpected failures is not copied into reports.

**Refresh.** `refresh()` reads every source in parallel under `sourceTimeoutSeconds`; concurrent calls share one run, and a source registered during a run is read by a follow-up pass of the same run. The snapshot is replaced as a whole when a run ends, so `snapshot()` and `find()` keep serving the last good index meanwhile. A failed read keeps that source's previous entries and marks them `stale`. A burst of registrations starts one background refresh. The scheduled refresh calls the same `refresh()`.

**Ranking.** Score = `ranking.relevance` times text relevance + `ranking.evaluator` times the verdict + `ranking.trust` times the weight of the publisher's level. Each query token scores 1 for a name word, 0.8 inside the name, 0.5 in the description or cost notes, 0.4 in the publisher; relevance is the mean over distinct tokens, and an entry that matches no token is dropped. The verdict part is the pass rate of a passing run, the shortfall below 1 of a failing run, and 0 without a run. Scores are rounded to nine decimals and ties order by id, so the order is the same on every run.

**Teardown.** Disposal clears the timer, aborts every read through its signal, waits for the running refresh, and rejects it and later calls with `CAPABILITY_CLOSED`.

See the [capabilities subsystem](../../../docs/subsystems/capabilities.md) for the failure codes and the report fields.

<a id="further-exploration"></a>
## Further Exploration

- [Capabilities subsystem](../../../docs/subsystems/capabilities.md): entry fields, source contract, failure codes, ranking.
- [Atomic capabilities and self-extension design](../../../.agents/notes/proposed/feature/2026-12-03-atomic-capabilities-and-self-extension.md): why the catalog is a separate index and how install approval will use it.
- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout that the pack source reads.
- [Environment images](../environment-images/README.md): the catalog behind the image source.

<a id="model-experience"></a>
## Model Experience

### Capability catalog

#### What the model sees

Nothing yet. This package registers no prompt text and no tool schemas; `capability_find` and `capability_request` arrive in a later work package and will return entries from this index.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The `capability_index` storage domain is not used.** The snapshot lives in memory and is rebuilt at start, so a restart serves an empty index until the first refresh ends; persisting it needs a storage domain with its own acknowledgement.
- **The index is not model-visible.** `capability_find`, `capability_request`, and the `capability/installed` event belong to a later work package.
- **Pack verdicts come from `ctx.bench` only.** Packs without a finished run for their package version have no `evaluator`; other kinds never have one.
- **npm plugins carry no digest.** The plugin market index pins git sources by commit and npm versions by nothing, so those entries have `digest: undefined`.
- **The registry listing is read in full.** The registry has no filter by name, so a read follows pages until every allowed name was seen or `registry.maxPages` ends it as `CAPABILITY_SOURCE_INCOMPLETE`.
- **The registry format is the `v0` server list of the official registry.** A registry that answers another document fails as `CAPABILITY_SOURCE_INVALID`.
- **Pack directories are configured, not discovered.** A pack outside `packs` is not indexed.
- **Remote skill registries are not read directly.** Skills from a configured skill registry appear when the skill registry's providers expose them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Tests use recorded registry pages in `tests/fixtures` and never open a socket; the production `fetchTransport` is covered with a stubbed `fetch`. Timer tests use the fake clock and assert `pendingTimers` after teardown.

</details>
