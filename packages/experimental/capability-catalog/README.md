---
description: "Capability catalog: one ranked index of plugin market entries, allow-listed MCP registry servers, skills, environment images, and domain packs, with per-source reports, a shared scheduled refresh, and the capability_find and capability_request tools."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-capability-catalog

English | [中文](README.zh.md)

## Summary

Provides `ctx.capabilities`, an index of what an agent could install or enable: plugin market entries, MCP registry servers on a curated allow list, skills, environment images, and domain packs. Each source is a registered provider; a failing source is reported on its own and never empties the others. Entries are ranked by text relevance, bench verdicts, and publisher trust, and the index refreshes on a schedule and on demand. It also registers two model tools: `capability_find` searches the index, and `capability_request` asks a person to approve installing one entry into the requesting agent's own composition, then installs it and logs `capability/installed`.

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
| `find.maxResults` | `10` | Most entries one `capability_find` call returns (1 to 100). |
| `install.allowDeploymentScope` | `false` | Whether `capability_request` may name the `deployment` scope. Without it the scope is refused as `CAPABILITY_SCOPE_DENIED`. |
| `install.timeoutSeconds` | `600` | Seconds one install may last before it is aborted as `CAPABILITY_INSTALL_FAILED`. |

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

### Finding and installing

`capability_find(query, kind?)` and `capability_request(entry, scope?, reason)` mount with the plugin; `capability_request` writes, so it needs an approval channel (an approval answerer, or the human inbox of a resident). The plugin installs `plugin` entries through `ctx.pluginManager` and mounts them in the requesting agent's preset composition through `ctx.agentPresets`; other kinds are refused as `CAPABILITY_INSTALL_UNSUPPORTED` until their installer registers through `ctx.capabilityInstalls.registerInstaller()`.

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'

declare const ctx: Context
declare const agent: Agent

const plan = ctx.capabilityInstalls.plan({ entry: 'plugin:diagram-render@1.0.0', scope: 'agent', agent, reason: 'draw the architecture' })
```

<a id="understand-the-implementation"></a>
## Understand the implementation

**Entries.** An entry holds `id` (`<kind>:<name>@<version>`, branded `CapabilityEntryId`), `kind` (`plugin`, `mcp-server`, `skill`, `environment-image`, `pack`), `name`, `description`, `publisher`, `version`, `digest`, `permissions`, `network`, `credentials`, `costNotes`, and `evaluator` when bench judged the entry. `description` is an addition to the design record, which has no text for relevance to match. `digest` is `undefined` when the source does not pin the content; consumers must treat that as unpinned. `permissions` are tags such as `effect:write`, `secrets`, `tool:Bash`, `transport:stdio`, `runs-in-environment`, `unverified`, and `undeclared`; `credentials` hold names, never values.

**Sources.** A source is `{ name, read(signal) }` registered with `registerSource()`, which returns the disposer; the plugin registers its own through `ctx.effect()`. The plugin market source pages through every configured index of `ctx.pluginMarket` and keeps each plugin's default version; the declared permissions count as verified only when the market verified the publisher signature. The registry source lists `/v0/servers?version=latest` page by page through an injectable transport, keeps allow-listed names, and stops once it has seen all of them. The skill source reads `ctx.skills.snapshot()`, so local, plugin-embedded, and registry skills all arrive through the skill registry's providers and third-party skills carry their publisher, version, and digest. The image source reads `ctx.environmentImages.list()`. The pack source reads `package.json` and `eval/manifest.json` of each directory and takes the latest finished bench run of the pack's suite and version through `ctx.bench`, judged by the pack's thresholds.

**Failures per source.** A read that fails as a whole becomes a `SourceReport` with a typed `CAPABILITY_SOURCE_*` code and a message in English and Chinese that names the source and says that its last good entries stay in use. Items a source cannot use are rejected one by one with a reason that never quotes the offending value: a registry server with a malformed record, a deprecated server, a pack directory without a readable manifest, a plugin without a compatible version. Raw error text of unexpected failures is not copied into reports.

**Refresh.** `refresh()` reads every source in parallel under `sourceTimeoutSeconds`; concurrent calls share one run, and a source registered during a run is read by a follow-up pass of the same run. The snapshot is replaced as a whole when a run ends, so `snapshot()` and `find()` keep serving the last good index meanwhile. A failed read keeps that source's previous entries and marks them `stale`. A burst of registrations starts one background refresh. The scheduled refresh calls the same `refresh()`.

**Ranking.** Score = `ranking.relevance` times text relevance + `ranking.evaluator` times the verdict + `ranking.trust` times the weight of the publisher's level. Each query token scores 1 for a name word, 0.8 inside the name, 0.5 in the description or cost notes, 0.4 in the publisher; relevance is the mean over distinct tokens, and an entry that matches no token is dropped. The verdict part is the pass rate of a passing run, the shortfall below 1 of a failing run, and 0 without a run. Scores are rounded to nine decimals and ties order by id, so the order is the same on every run.

**Install.** `capability_request` resolves the entry and scope into an `InstallPlan` (entry, agent, preset, environment, the model's reason, and the installer's changes). A `tools/pre-execute` listener denies an impossible request with its typed failure before anyone is asked, and otherwise asks with the exact diff: kind, name, version, publisher, id, agent, preset, environment, scope, reason, permissions, network domains, credentials, content pin, cost notes, and each change. The approval service decides; the plan shown is pinned for that call, and the install step fails closed with `CAPABILITY_APPROVAL_REQUIRED` unless an `approval/decided` allow for the same call was recorded. The install then rechecks that the catalog still holds the entry with the approved digest (`CAPABILITY_DIGEST_MISMATCH`), runs the installer under `install.timeoutSeconds`, appends `capability/installed` to the Session, and appends a `capability-install` record to the human-inbox audit stream. Denial, rejection, cancellation, and a failed or timed-out install leave the profile and the tool set unchanged and reach the model as a typed error. With no approval channel the request is denied before installing; a resident's request is suspended into its inbox and continues when a person decides.

**Plugin installs.** The plugin installer calls `installBundle` with `enabled: false` for the `agent` scope, so the package lands in the profile without joining other Sessions, then reads its rows through `pluginManager.scopedRows()` and mounts them as the `capabilities` overlay layer of the Agent's preset composition. The overlay emits `tools/change`, so the next step lists the new tools and the request header is logged again. The `deployment` scope installs with `enabled: true`. A version other than the approved one, or a mount failure, removes the package again.

**Teardown.** Disposal clears the timer, aborts every read and every install in flight through its signal, waits for the running refresh, and rejects it and later calls with `CAPABILITY_CLOSED`.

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

Two tool schemas, `capability_find` and `capability_request`, each with a short description. `capability_find` results list per entry: `id`, `kind`, `name`, `version`, `publisher`, `trust`, `score`, `description`, `permissions`, `network`, `credentials`, `costNotes`, `digest`, and `evaluator` when known, plus `total`, `truncated`, and the sources that were unavailable. `capability_request` returns `{ status: "installed", entry, scope, packageName, version, availableFrom }` or a typed error whose `code` is one of `CAPABILITY_NOT_FOUND`, `CAPABILITY_SCOPE_DENIED`, `CAPABILITY_INSTALL_UNSUPPORTED`, `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_DIGEST_MISMATCH`, `CAPABILITY_ALREADY_INSTALLED`, `CAPABILITY_INSTALL_FAILED`, or an approval denial. After an install the Agent's tool list grows from its next step, which logs one more request header.

#### Token effect

Both schemas add a fixed cost to every request header. A `capability_find` result costs tokens in proportion to `find.maxResults`; the default of 10 keeps it to a few thousand tokens at most.

#### KV Cache effect

Registering the tools at start changes the tool list once. An install changes the tool list at the next step, so the prompt prefix after the tool list is rebuilt once for that Agent; other Agents and Sessions are unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The `capability_index` storage domain is not used.** The snapshot lives in memory and is rebuilt at start, so a restart serves an empty index until the first refresh ends; persisting it needs a storage domain with its own acknowledgement.
- **Only `plugin` entries install.** MCP servers, skills, environment images, and domain packs are refused as `CAPABILITY_INSTALL_UNSUPPORTED` until their installers register.
- **An agent-scope install lasts for the process.** The package stays in the profile and `capability/installed` stays in the Session log, but the preset overlay is not mounted again when the Session resumes in a new process; request the capability again; the package is already in the profile, so the request asks for approval and mounts it without installing.
- **No Web card yet.** The host presenters and persisted result metadata exist; the Web client renders both tools with the generic card.
- **The `agent` scope reaches presets, not environments.** Environment-scoped mounting waits for an environment installer.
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
