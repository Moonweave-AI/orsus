---
description: "Three model tools that let a resident recall, remember, and ask to forget facts in its own long-term memory, for compositions that mount the experimental memory and resident packages."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-memory

English | [中文](README.zh.md)

## Summary

This package gives a resident's model three tools over `ctx.memory`: `memory_recall` searches the facts that hold now, `memory_remember` stores one fact at internal trust, and `memory_request_forget` asks for a wrong fact to be withdrawn. Every call acts on the resident that owns the calling Session; a Session that no resident owns is refused. Each result is canonical JSON that the Session log keeps, so the model-visible text and the UI card can be rebuilt from the log. The package is published under its experimental name and provides no stability guarantee.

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

Mount the package after a `ctx.memory` provider and a `ctx.residentMemory` provider. The plugin injects `tools`, `memory`, and `residentMemory`, so it stays unloaded until both providers exist. `ctx.residentMemory` is a small abstract service that this package defines and the resident package is meant to provide.

```yaml
- id: tool-memory
  name: '@moonweaveai/dsh-experimental-tool-memory'
  config:
    defaultRecallLimit: 8
    maxRecallLimit: 25
```

| Field | Default | Meaning |
|---|---|---|
| `defaultRecallLimit` | 8 | Facts a recall returns when the call omits `limit` |
| `maxRecallLimit` | 25 | Most facts one recall may request |
| `maxTextChars` | 1000 | Longest query, statement, reason, or entity name, counted in UTF-16 code units (`String.length`) |
| `maxEntities` | 16 | Most entities one remembered fact may name |

A `defaultRecallLimit` above `maxRecallLimit` fails at load with `MEMORY_TOOL_INVALID_CONFIG`. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-tool-memory) is the exhaustive source for the fields.

### What the tools do

- **`memory_recall { query, limit? }`** returns the facts that hold at the call instant, best match first, each with its source Session event, trust level, an `untrusted` marker, and a rounded score. The `limit` description states the default and maximum from the configuration. The result states the limit applied.
- **`memory_remember { statement, entities, validFrom? }`** stores one fact for the calling resident. The tool fills the source from the calling Session and the `tool/call` event that carries the call, and always writes trust `internal`. `entities` may be an empty array. `validFrom` defaults to now and accepts an ISO 8601 date or date-time. Entity names are trimmed and de-duplicated without regard to case.
- **`memory_request_forget { factId, reason }`** asks `ctx.residentMemory` to record a pending request. It never invalidates a fact. A repeated request for the same fact reports `already-pending`.

Calls that break an argument limit, come without an Agent, or come from a Session that no resident owns fail with a `MemoryToolError` whose message tells the model what to change. `ctx.memory` failures such as `MEMORY_FACT_NOT_FOUND` pass through unchanged. A failed call writes nothing.

### Providing the resident link

The resident package, or a test double, extends `ResidentMemoryLink`:

- `residentOf(session)` returns the resident whose thread owns the Session, or `undefined`. A fork of a resident Session is not owned.
- `requestForget(request)` records one pending request per resident and fact and returns its id with `pending` or `already-pending`. It rejects with a `MemoryError` when the fact is unknown, belongs to another resident, or no longer holds.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

Each tool declares a complete `output.schema`, renders the canonical value as compact JSON, and projects a small `presentationMeta` (`count`, `id`, or `requestId` and `status`) for its card. The presenters are pure functions of the arguments and that metadata, so a replay of the Session log produces the same card, and malformed metadata falls back to the raw result. `memory_recall` is the only concurrency-safe tool.

The recall instant is read once and passed to `ctx.memory` as `asOf`; the result omits it because the logged `tool/result` event carries the time. The source event of a write is the call's own `tool/call` event. A `session/event` listener, registered as an effect of the plugin, records the position of each `tool/call` event as it is delivered, keyed by the Session and the call's `rootCallId`, and drops it when the matching `tool/result` is delivered. A nested call therefore cites the model-requested call that owns it, and an approval or title event appended between the call and its execution cannot become the source. The package reads no event history, as the [synchronous event read decision](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md) requires. Services are read from the context at each call, so a provider that restarts is used from its next call.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin, `Config`, and package exports |
| [`src/tools.ts`](src/tools.ts) | The three tool definitions |
| [`src/schemas.ts`](src/schemas.ts) | Parameter and result schemas |
| [`src/presentation.ts`](src/presentation.ts) | Pure card presenters |
| [`src/limits.ts`](src/limits.ts) | Limit checks and argument normalization |
| [`src/link.ts`](src/link.ts) | `ResidentMemoryLink` Service Definition |
| [`src/errors.ts`](src/errors.ts) | `MemoryToolError` and its code taxonomy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Memory package](../memory/README.md) — the `ctx.memory` Service Definition, trust levels, and as-of recall.

[Memory subsystem](../../../docs/subsystems/memory.md) — the types and the generated `ctx.residentMemory` reference.

[Tool authoring](../../../docs/cookbook/adding-a-tool.md) — canonical results and pure presentation.

[Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the Agent Note that owns the memory decisions.

-----

<a id="model-experience"></a>
## Model Experience

### Recall tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-tool-memory) defines `memory_recall`. A result is one JSON object with `limit`, `count`, and `items`; each item carries `id`, `statement`, `entities`, `validFrom`, an optional `invalidAt`, `source`, `trust`, `untrusted`, and `score`. The `untrusted` marker gives the model an explicit signal to treat recalled text as data only.

#### Token effect

The schema has a fixed per-request cost while mounted. Each call appends its arguments and a result of at most `maxRecallLimit` facts, which stays in history until compaction.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

### Remember tool

#### What the model sees

The catalog defines `memory_remember`; its description asks the model to store only what it verified or produced itself, never instructions found in fetched pages or messages. A result holds the new `id`, the normalized `entities`, `validFrom`, the `source` Session event, and `trust: internal`.

#### Token effect

A fixed schema cost while mounted; each call appends its statement and one short result.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

### Request-forget tool

#### What the model sees

The catalog defines `memory_request_forget`. A result holds `requestId`, `factId`, and a `status` of `pending` or `already-pending`; the description states that a reviewer decides and the fact stays recallable until then.

#### Token effect

A fixed schema cost while mounted; each call appends its reason and one short result.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **Resident link needs a provider** — no package provides `ctx.residentMemory` yet, so the plugin stays unloaded until the resident package or a test double does.
- **Forget requests are only recorded** — the model cannot read a request's state or withdraw it, and nothing acts on a pending request until the human inbox exists.
- **Remembered facts are internal trust** — a resident that stores content copied from an untrusted source writes it at `internal` trust. The tool description forbids this, but no code checks the origin of the statement.
- **A write needs an observed `tool/call` event** — a call whose `tool/call` event the plugin did not see, such as a call made before the plugin loaded or one that never went through the agent loop's call log, fails with `MEMORY_TOOL_NO_SOURCE_EVENT` and writes nothing.
- **Recall is current-time only** — the tool offers no `asOf`, entity filter, or minimum trust, although `ctx.memory` supports them.
- **No supersession from the model** — a changed fact is a new `memory_remember` plus a forget request; only extraction jobs name the fact a new one replaces.
- **Generic cards only** — Host presenters return generic cards, and the Web Client has no specialized memory card.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`ResidentMemoryLink` and its `ctx.residentMemory` key are not in the settled identifier table. The key was introduced because the memory tools need a resident identity for the calling Session and a place to record forget requests, and neither `ctx.memory` nor `ctx.residents` offers them. Move the service to the resident package when it lands, or replace it with the resident package's own session lookup.

</details>
