---
description: "The model-facing history_recall tool for agent developers: list the compacted segments of a session by stable id and read one segment's exact original messages back."
kind: "package-reference"
---

# @moonweaveai/orsus-tool-recall

English | [中文](README.zh.md)

## Summary

Compaction replaces older messages with a summary, but the session log keeps the originals. Mount this plugin to give the model one read-only tool, `history_recall`, that lists the session's compacted segments by their stable ids and returns one segment's original messages as a paged transcript. Each recall is an ordinary logged tool call and result, so replay and resume reproduce exactly what the model read. The tool adds one fixed schema to every request while mounted.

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

Mount this plugin next to a compaction backend when the model should be able to recover detail a summary dropped. It needs `ctx.tools` and `ctx.sessionQuery` and reads only the calling agent's own session. The shipped `orsus` base does not mount it.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-tool-recall'
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `pageChars` | `12000` | Maximum characters of transcript one call returns; longer segments continue through `offset` |
| `maxSegments` | `50` | Maximum segments one listing shows, newest last |
| `previewChars` | `160` | Maximum characters of each segment's summary shown in a listing |

Each field must be a positive safe integer; the plugin fails at load otherwise. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-tool-recall) is the exhaustive source.

### What the model can do

| Call | Result |
|---|---|
| `history_recall` | One line per compacted segment: its id, the replaced event range, event count, estimated tokens, and the start of its summary |
| `history_recall` with `id` | The segment's original messages as `#<seq> <role>` entries, up to `pageChars` characters |
| `history_recall` with `id` and `offset` | The next page, using the `nextOffset` of the previous page |

A segment id is the `compactionId` of the `compaction/*` events that created it. It never changes: a later compaction that shadows an earlier checkpoint adds a new segment and leaves the earlier id and its original messages recallable. Recalling the later segment shows the earlier checkpoint's logged text.

### Failures and recovery

An id that is not a committed compaction of the calling session is refused with `RECALL_UNKNOWN_SEGMENT`, whether it never existed or belongs to another session. An `offset` outside the transcript, inside a surrogate pair, or without an `id` is refused with `RECALL_INVALID_OFFSET`. A caller without an agent is refused with `RECALL_MISSING_AGENT`. When the session log cannot be read, the model receives `RECALL_READ_FAILED` with a fixed message and the cause goes only to the internal log. Cancellation is preserved.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The tool is a pure function of the session log. It takes an exact cut of the calling session through `ctx.sessionQuery.observeSession`, an asynchronous read, and releases the lease before returning. It uses none of the synchronous readers that the [synchronous-read deprecation](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md) bans. The cut exposes the whole event array, and every call scans it to rebuild the segment index, because `ctx.sessionQuery` offers no windowed read of one segment's events and the log has no segment projection; the deprecation note's requirement that each read cover only the requested window is therefore not yet met (see Known Limitations). The tool attests `effect: 'read'`, and its results are untrusted input to `orsus-experimental-taint`, which lowers the Session's trust for the rest of the turn because a recalled span may hold fetched pages, MCP results, or other outside content.

A segment exists when a `compaction/summary` event is followed by the checkpoint `user/message` carrying the same `compactionId`. A summary whose replacement never landed replaced nothing and is not listed. The transcript renders every event in the summary's `shadowedSeqs` that derives a message, in surface order: text blocks verbatim, reasoning as `[reasoning] …`, tool calls as `[tool-call <name>] <arguments>`, and any other block as its type name.

The recalled text is the ordinary `tool/result` content. Its persisted `meta` records the call kind, segment id, page offset, returned length, and total length, so the recall is logged and a UI card derives from the log alone. No event type is added and no session format version changes.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, tool definition, and call flow |
| [`src/config.ts`](src/config.ts) | Config schema, defaults, and load-time validation |
| [`src/segments.ts`](src/segments.ts) | Segment index, transcript rendering, and character paging |
| [`src/output.ts`](src/output.ts) | Canonical result schema and model-facing text |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Recallable compaction proposal](../../../.agents/notes/proposed/feature/2026-07-06-recallable-compaction.md) — the full design, of which this package is the in-session recall step.
- [compaction seam](../compaction/README.md) — the `compaction/*` events whose ids this tool exposes.
- [compaction-basic](../compaction-basic/README.md) — the backend that produces the segments.
- [Compaction subsystem reference](../../../docs/subsystems/compaction.md#segment-recall) — recall vocabulary and results.
- [Generated tool catalog](../../../docs/tool-catalog.md#moonweaveaiorsus-tool-recall) — the schema the model sees.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema

#### What the model sees

The model sees the generated [`history_recall` schema](../../../docs/tool-catalog.md#moonweaveaiorsus-tool-recall): an optional `id` string and an optional `offset` integer. The description states that calling without arguments lists compacted segments.

#### Token effect

One fixed small schema is sent on each request while the plugin is mounted.

#### KV Cache effect

Prefix-stable while the plugin and its configuration are unchanged.

### Tool results

#### What the model sees

A listing is one line per segment, ending with a count when older segments were omitted. A recall is the transcript page; a non-final page ends with a line naming the `id` and `offset` that continue it.

#### Token effect

Output is bounded by `pageChars` per call and stays in logged history until a later compaction shadows it.

#### KV Cache effect

Results are appended after the reusable request prefix and do not invalidate earlier cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Ids are discovered by listing** — checkpoint text does not yet name its segment id, so the model learns ids from the listing call.
- **No search** — the tool reads one segment by id; it does not search across segments.
- **Original events only** — recall renders the logged message events and ignores later image-offload selections. A tool result is rendered without its call id and error flag, so two parallel calls to the same tool cannot be matched to their results.
- **Each call reads the whole log** — the segment index is rebuilt from the complete event array on every call; a windowed read and a segment projection are deferred until `ctx.sessionQuery` offers a bounded read of selected events.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context. The proposal linked above also describes id footers in checkpoint text and a `history_search` tool; neither is implemented here.

</details>
