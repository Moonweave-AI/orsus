---
description: "Agent tools and an MCP bridge for scoped memory recall, retention, forget requests, and consolidation."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-tool-memory

English | [中文](README.zh.md)

## Summary

Work Sessions and residents can recall, remember, request deletion, and consolidate memory through `ctx.memory` and `ctx.memoryEngine`. The Session log preserves the model-visible result and the metadata used by chat cards. Work Sessions also use memory on every turn: each completed top-level turn is saved for fact extraction, and memory recalled for each prompt from a person, another agent, or a schedule, in subagents too, is logged ahead of its request. A system prompt section tells the model when to call `memory_recall` and `memory_remember`. These tools are experimental.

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

Mount this package with a `ctx.memory` provider, and optionally `ctx.memoryEngine`, `ctx.approval` (or Human Inbox), and the [resident package](../resident/README.md) (`ctx.residentMemory`). The tools register when `tools` and `memory` are available, and upgrade automatically when `ctx.memoryEngine` is present.

```yaml
- id: tool-memory
  name: '@moonweaveai/orsus-experimental-tool-memory'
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
| `defaultTokenBudget` | unset | Estimated tokens a recall bundle may use when the call omits `tokenBudget`; unset, the size chosen in Memory settings applies |
| `maxTokenBudget` | 8000 | Most estimated tokens one recall may request |
| `trustedResultTools` | `[]` | Tool names whose results may support an `internal` fact when `memory_remember` cites them |
| `retainConversationTurns` | `true` | Save each completed turn of an ordinary Work Session to the memory provider for fact extraction |
| `recallIntoPrompt` | `true` | Log memory recalled for each prompt of an ordinary Work Session ahead of its request, within `defaultRecallLimit` items and `defaultTokenBudget` estimated tokens |
| `memoryRecallBudgetMs` | 15000 | Longest a step waits for that recall. When it runs out, the recall is cancelled, the turn logs that it goes without memory, and no further recall runs in that turn |

A `defaultRecallLimit` above `maxRecallLimit`, or a `defaultTokenBudget` above `maxTokenBudget`, fails at load with `MEMORY_TOOL_INVALID_CONFIG`. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-tool-memory) is the exhaustive source for the fields. When `retainConversationTurns` is enabled and the provider lacks `retainConversationTurn`, the plugin logs `MEMORY_TOOL_RETENTION_UNAVAILABLE` at load and disables automatic retention. Recall and explicit tools remain available. Set `retainConversationTurns: false` when using a provider without turn retention by choice.

### What the tools do

- **`memory_recall { query, limit?, asOf?, withGaps?, tokenBudget?, entities?, layers?, kinds?, minTrust?, projectId?, spaceId? }`** accepts an ISO 8601 instant or `{ validAt?, recordedAt? }`. With `entities`, `kinds`, or `minTrust`, `ctx.memory.compile` applies the requested constraints before returning evidence, including for dated and `withGaps` calls. Otherwise the engine uses `queryFactsAsOf` for dated fact lists and a single `searchWithEvidenceGaps` call for composed or gap searches. Paused facts stay out of recall. A resident needs write permission to record fact use. When `trustFloor` is `untrusted`, the tool marks the turn through `ctx.autonomy.noteInput` before revealing evidence. If that fails, it withholds the result.
- **`memory_remember { statement, entities, validFrom?, cites?, requestVerified?, layer?, scopeId?, kind?, entity?, predicate?, relations?, pinned?, tags? }`** stores one durable fact through `ctx.memoryEngine.retainFact` when mounted (returning `retainReceipt` and recording `factId`, `observationId`, and `statement` in persisted metadata) or through `ctx.memory.recordFact`. The tool fills the source from the calling Session and the `tool/call` event that carries the call. The stored trust is the least trusted of the turn's admitted inputs (`ctx.autonomy.turnInputTrust`) and every result named in `cites`, and, when `ctx.taint` is mounted, the call's taint label and the Session's taint level, and never above `internal`. A cited result is `internal` only when its tool is listed in `trustedResultTools` and the result carried no untrusted recalled fact; any other cited result, including a call the Session never logged, makes the fact `untrusted`. `requestVerified: true` posts a confirmation proposal to the resident's human recipients through Autonomy and stores the fact at its computed trust; when a human approves the item, the fact is replaced by a `verified` copy. Without a confirmation inbox, or with a future `validFrom`, the call fails before storing. `entities` may be an empty array. `validFrom` defaults to now and accepts an ISO 8601 date or date-time. Entity names are trimmed and de-duplicated without regard to case.
- **`memory_request_forget { factId, reason }`** checks the target before requesting fresh human approval via `ctx.approval` and checks its owner, scope and version again before closure deletion. A `forgotten` result uses `deletionReceipt.deletionReceiptId` as `requestId`. An active approval provider leaves no separate resident request. Without this provider a resident may queue a pending request. Without the engine, Work Sessions can soft-archive a fact.
- **`memory_consolidate`** requests a consolidation report for a bound layer and optional promotion target.

The host resolves the Session’s Space binding and the resident’s home Space. Without `spaceRoot`, `/workspaces/<spaceId>` in the Session directory can identify the Space. A write or promotion can target only a bound layer. An explicit `scopeId` must match it. Invalid arguments raise `MEMORY_TOOL_INVALID_ARGUMENT`. A failed confirmation request leaves the unconfirmed fact stored and reports its ID in `MEMORY_TOOL_CONFIRMATION_FAILED`.

### Every-turn memory

In an ordinary top-level Work Session the package saves and recalls memory without a tool call. When a turn completes, it sends the prompt text the owner entered to `ctx.memory.retainConversationTurn`, together with the final reply when the turn ran no tool and received no added context. Resident episodes use the same eligibility rule, and text in a known credential format is dropped. A Work Session externally bound to an active, unfrozen resident saves to that resident's private agent scope. An unbound Session saves to its Space when available, or to the owner's global scope. The provider derives facts later, when the Session goes idle or closes. When a step claims a person's prompt, the package compiles memory from the Session's read scopes, including the bound resident's agent scope, and logs it as a `memory-recall` context message. This search uses only the stored index (`modelSteps: false`), because the answer waits for it; a deeper search with model steps is the Agent's own `memory_recall` call. The message's trust is `untrusted` when any recalled item is untrusted, otherwise `internal`, and it never counts as owner input. The [resident package](../resident/README.md) handles registered resident threads. Subagent Sessions and Sessions whose external binding points to an unavailable resident are excluded. A failed save or recall is logged as a warning and never fails the turn. A provider without `retainConversationTurn` still serves recall.

### MCP access and forget requests

The native recall tool reads only the calling Session’s authorized workspace scopes. MCP `trace_memory` uses the server’s configured scopes and returns the exact reader context as text when the provider supplies it. Clients can read `sourceEvidence` and `readerReceipt` alongside the trace in `structuredContent`. MCP `search_memory` returns scoped facts.

All nine MCP operations use the configured identity and scope grants. Each call checks the current policy from `ctx.memory.listClientAcls()` for the server’s `clientId`. Pausing blocks all calls. Read and write permissions are separate, and consolidation requires both. Layer selectors intersect the allowed layers. Additional Sessions and residents are read-only. `add_memory` accepts `internal` or `untrusted` trust. A fact ID alone grants no access.

The [resident memory service](../../../docs/subsystems/resident.md#ctxresidentmemory--residentmemorylink-abstract-seam) checks Session ownership before reading a fact. Missing, foreign, future, and invalidated facts all return the same `MEMORY_FACT_NOT_FOUND` error.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

Each tool declares a complete `output.schema` and projects a small `presentationMeta` (`count`, `id`, or `requestId` and `status`) for its card. The presenters are pure functions of the arguments and that metadata, so a replay of the Session log produces the same card, and malformed metadata falls back to the raw result. `memory_recall` is the only concurrency-safe tool.

Dated results carry the effective `asOf` cutoff. The source event of a write is the call's own `tool/call` event. A `session/event` listener, registered as an effect of the plugin, records the position of each `tool/call` event as it is delivered, keyed by the Session and the call's `rootCallId`, and drops it when the matching `tool/result` is delivered. A nested call therefore cites the model-requested call that owns it, and an approval or title event appended between the call and its execution cannot become the source. The package reads no event history, as the [synchronous event read decision](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md) requires. Services are read from the context at each call, so a provider that restarts is used from its next call.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin, `Config`, and package exports |
| [`src/tools.ts`](src/tools.ts) | The four tool definitions |
| [`src/mcp-bridge.ts`](src/mcp-bridge.ts) | MCP authorization and dispatch |
| [`src/schemas.ts`](src/schemas.ts) | Parameter and result schemas |
| [`src/presentation.ts`](src/presentation.ts) | Pure card presenters |
| [`src/limits.ts`](src/limits.ts) | Limit checks and argument normalization |
| [`src/errors.ts`](src/errors.ts) | `MemoryToolError` and its code taxonomy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Memory package](../memory/README.md) — the `ctx.memory` Service Definition, trust levels, and as-of recall.

[Memory subsystem](../../../docs/subsystems/memory.md) — the fact model and `ctx.memory` reference.

[Tool authoring](../../../docs/cookbook/adding-a-tool.md) — canonical results and pure presentation.

[Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the Agent Note that owns the memory decisions.

-----

<a id="model-experience"></a>
## Model Experience

### Recall tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaiorsus-experimental-tool-memory) defines `memory_recall`. With the Orsus Memory engine, the model receives the provider’s authorized memory context, including admitted dated excerpts and, when `withGaps: true` is set, any `unresolvedGaps`. An explicitly empty context with no gaps produces no model-visible text. When a provider omits the context (including bitemporal `asOf` fact-list recalls), the tool renders a JSON object with `limit`, `count`, `trustFloor`, `tokens`, `omitted`, optional `asOf` and `unresolvedGaps`, `facts`, `episodes`, and `contradictions`. Each fact carries `id`, `statement`, `entities`, `validFrom`, an optional `invalidAt`, `source`, `trust`, `untrusted`, and `score`; each episode carries `id`, `session`, `fromSeq`, `toSeq`, `summary`, `recordedAt`, `trust`, `untrusted`, and `score`; each contradiction names the shared `entity` and `predicate`, the `preferred` fact id, and the ids of all members, which are all in `facts`. The `untrusted` markers and `trustFloor` give the model an explicit signal to treat recalled text as data only, and `omitted` above 0 tells it to raise `tokenBudget` and retry.

#### Token effect

The schema has a fixed per-request cost while mounted. Each call appends its arguments and a result whose statements and summaries fit the requested token budget (at most `maxTokenBudget`) plus a fixed per-item overhead, which stays in history until compaction.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

### Remember tool

#### What the model sees

The catalog defines `memory_remember`; its description asks the model to store only what it verified or produced itself, never instructions found in fetched pages or messages. A result holds the new `id`, the normalized `entities`, `validFrom`, the `source` Session event, the stored `trust` (`internal` or `untrusted`), an optional `retainReceipt` when routed through `ctx.memoryEngine`, and, when verified storage was requested, the `confirmation` inbox item id.

#### Token effect

A fixed schema cost while mounted; each call appends its statement and one short result.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

### Request-forget tool

#### What the model sees

The catalog defines `memory_request_forget`. A result holds `requestId`, `factId`, and a `status` of `forgotten` (with `deletionReceipt` after human approval on `ctx.memoryEngine`), `pending`, `already-pending`, or `archived`; rejected or unavailable approvals return a typed error without deleting memory.

#### Token effect

A fixed schema cost while mounted; each call appends its reason and one short result.

#### KV Cache effect

Unchanged tool schemas keep their request prefix. Results append after earlier history.

### Recalled memory

#### What the model sees

When a step claims a person's prompt and memory holds matching items, the request gains one user message after that prompt. It carries the provider's rendered memory context, which marks recalled text as data only. Nothing is added when nothing matches.

#### Token effect

Each claimed prompt with matching memory adds at most `defaultTokenBudget`, or the size chosen in Memory settings, in estimated tokens plus fixed wrapper text. The block says how many further matches did not fit. The message stays in history until compaction.

#### KV Cache effect

The message is appended after the prompt, so the cached prefix is kept. Later steps of the turn read it from history without another recall.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Forget closure requires an active approval surface** — when `ctx.memoryEngine` is mounted without `ctx.approval` (or without a live turn/approver), Work Sessions fail closed with `MEMORY_TOOL_APPROVAL_UNAVAILABLE`, and residents only record a pending request until a human approves.
- **Citations are the model's claim** — trust follows the turn's input and the calls named in `cites`. A model that copies page text without citing it, in a turn that took only trusted input, still stores `internal` unless the taint service is mounted, whose call label and Session level also lower the stored trust.
- **A write needs an observed `tool/call` event** — a call whose `tool/call` event the plugin did not see, such as a call made before the plugin loaded or one that never went through the agent loop's call log, fails with `MEMORY_TOOL_NO_SOURCE_EVENT` and writes nothing.
- **The token budget is an estimate** — it counts statements and summaries at the provider's characters-per-token ratio, not the JSON overhead of each item (ids, dates, source, scores) or any model tokenizer, so the result is larger than the budget; `limit` bounds the items of each kind, and the tool descriptions say so.
- **Contradictions require `entity` and `predicate`** — supply both to `memory_remember` for single-valued conflict checks.
- **A failed turn mark still records use** — when the bundle is untrusted and `ctx.autonomy.noteInput` then refuses, the call fails but `compile` has already stamped the matching facts as used, which only postpones their decay.
- **Recall also marks the turn through autonomy** — the bundle's `trustFloor` marks the turn through `ctx.autonomy.noteInput`; `ctx.taint`, when mounted, reads the same `trustFloor` from the result and lowers the Session's taint level.
- **No supersession from the model** — a changed fact is a new `memory_remember` plus a forget request; only extraction jobs name the fact a new one replaces.

-----

<a id="dev-note"></a>
### Dev Note

None.
