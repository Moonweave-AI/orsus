---
description: "Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an approve or refuse decision for sensitive operations while it is untrusted."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-taint

English | [中文](README.zh.md)

## Summary

Tracks, for each Session, the lowest trust that has influenced the model since the last human-verified input, and decides what a sensitive tool call does while that trust is `untrusted`. Web, browser, MCP, channel, recalled-memory, unwritten-file, and untrusted bus input lower the level; a verified owner message clears it. A `tools/pre-execute` listener asks for approval or refuses external sends, external writes, egress and environment widening, credential use, capability installs, memory writes, and shared Space writes. Choose it for any deployment where an Agent reads content that its operator did not write and also holds tools that act outside the Host.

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

Choose this package when an Agent mixes untrusted input with tools that can send, write, install, widen access, or spend. It needs `ctx.tools` and `ctx.sessionProjections`; `ctx.egress`, `ctx.environments`, `ctx.residentBindings`, and `ctx.workingDirectory` are used when mounted. The gate applies to every Agent of the Host, not only residents.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-taint'
  config:
    sinks:
      external-send: approve
      egress-widen: refuse
```

| Field | Default | Meaning |
|---|---|---|
| `sinks` | see below | Policy per sink class while the turn is untrusted: `allow`, `approve`, or `refuse`. An absent class takes the default filled by `resolve()`. |
| `sinkTools` | `environment`, `capability_request`, `plugin_manager`, `workspace_act`, `memory_remember` | Rules that make named tools sinks, optionally selected by an argument value. |
| `mcpSink` | `external-send` | Sink class of an MCP tool that its provider did not attest as read-only; `none` disables the rule. |
| `untrustedTools` | web, browser, computer, channel, and MCP resource tools | Tool names or `*` patterns whose results are untrusted. |
| `memoryRecallTools`, `fileReadTools`, `fileWriteTools`, `fileEditTools`, `pathArguments` | `memory_recall`; `read`, `read_image`, `grep`, `glob`; `write`; `edit`, `str_replace_editor`; `file_path`, `path` | Tools whose results carry a recalled-fact trust or a file label, and the argument names that hold a path. |
| `trustedFileRoots`, `maxTrackedFiles` | `[]`, `10000` | Absolute directories whose files count as internal although the Agent did not write them, and the most file labels kept. |
| `signalEgress` | `true` | Whether a tainted Session switches the egress of its leased environments to `strict`. |

Default policies: `egress-widen` and `environment-widen` are `refuse`; the other six classes are `approve`. The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-taint) lists every accepted field. An invalid name, pattern, rule, root, or limit fails at load before anything registers.

### Reading the state and extending the rules

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-experimental-taint'

declare const ctx: Context
declare const session: Session

const state = ctx.taint.stateOf(session)
if (state.level === 'untrusted') console.log(`untrusted since ${state.cause?.ref ?? 'unrecorded input'}`)

const dispose = ctx.taint.registerSinkClassifier(call => call.toolName === 'vault_read' ? 'credential-use' : undefined)
dispose()
```

An agent-bus producer stamps `trust: ctx.taint.envelopeTrust(session)` on the `bus_envelope` message source so the recipient inherits the sender's taint; without a stamp an envelope is untrusted.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**State.** The `taint` Session projection folds the log: an admitted message lowers the level to its input trust (`inputTrustOf` of autonomy; a bus envelope is untrusted unless stamped `internal`), a verified message resets it, and each `plugin:taint/observed` record lowers it to the recorded trust. Records carry the tool name, call id, and rule, never content, and they are ignorable plugin records, so older readers skip them. An unreadable record counts as untrusted, so damage never raises trust. A resumed or forked Session folds to the same state.

**Labels.** `tools/result` labels each result: a registered labeler first, then MCP results, `untrustedTools` patterns, recalled facts (the lowest fact trust), and file reads. A file the Agent wrote takes the writer's label (`untrusted` when written while tainted, otherwise `internal`); a partial edit keeps the lower label; a file the Agent did not write is untrusted unless under `trustedFileRoots`. File labels live in memory, bounded by `maxTrackedFiles`; an evicted file reads as untrusted. A call stamped by the gate records the level its arguments were derived under (`labelOf`).

**Sink gate.** The `tools/pre-execute` listener calls `next()` first for allow and approve, so earlier denials still apply. Under taint it classifies a call (registered classifiers, then `sinkTools`, then the unattested-MCP rule) and applies the class policy: `allow` continues, `refuse` returns a typed denial naming the cause tool and the safe next step, and `approve` returns an `ask` decision that the approval service answers inline or through the human-inbox answerer. The decision is made in the executor, so a tool schema or prompt cannot bypass it.

**Egress.** After each state change, `egress.setTainted(environmentId, tainted, reason)` is called for the active leases of the Session or its bound resident. Marks are tracked per Session, so one Session's verified input cannot clear an environment another Session still taints. Disposing the plugin or a Session clears the marks it set.

**Failure.** If a record cannot be appended, the Session stays untrusted in memory until a verified message arrives, and the failure is logged. An egress service failure is logged and does not weaken the gate.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.taint`: state, labels, sink gate, egress signal |
| [`src/projection.ts`](src/projection.ts) | The `taint` Session projection |
| [`src/config.ts`](src/config.ts) | Config schema and `resolve` defaults |
| [`src/egress.ts`](src/egress.ts) | Per-Session egress marks |
| [`src/files.ts`](src/files.ts) | Bounded file labels |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Autonomy subsystem](../../../docs/subsystems/autonomy.md#taint-and-sinks): where taint sits beside autonomy levels.
- [Environment egress](../environment-egress/README.md): the `strict` posture this package switches on.
- [Autonomy package](../autonomy/README.md): input trust labels that taint reuses.

<a id="model-experience"></a>
## Model Experience

### Taint and sink gating

#### What the model sees

This package registers no prompt text and no model tools. A refused sink call returns a tool error with name `TaintSinkRefused` and code `TAINT_SINK_REFUSED` that names the tool, its sink class, the tool whose result carried untrusted input, and the next step (ask the user to send a new message). An approved-by-ask call shows the approval question and, when rejected, the standard rejection result.

#### Token effect

Zero direct token effect on prompts or tool schemas. A refusal or rejection adds one short tool result.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Bus stamping is a request to `agent-bus`.** The bus does not yet stamp `trust` from `ctx.taint.envelopeTrust`, so every envelope is untrusted. The package reads the stamp; the bus must write it.
- **Approval is inline only.** Outside a foreground turn the `approve` policy uses the existing approval path (the human-inbox answerer for residents); an inbox continuation that resumes the call after a later decision belongs to S8-2.
- **Residents can be asked twice.** A resident's tool also passes the autonomy gate; when both decide `ask`, the same call can raise two approvals until the autonomy gate reads the taint decision.
- **Tool arguments are labeled, not traced.** `labelOf` records the taint a call ran under; the package does not track which argument bytes came from which input.
- **File labels are per Host process.** A restart forgets them, so a file the Agent wrote earlier reads as untrusted unless under `trustedFileRoots`. The conservative direction is deliberate.
- **Harness context is internal.** After the first model request of a turn the level is at most `internal`, so an internal recall or file read adds no record.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
