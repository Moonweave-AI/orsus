---
description: "Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an approve or refuse decision for sensitive operations while it is untrusted."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-taint

English | [中文](README.zh.md)

## Summary

Tracks, for each Session, the lowest trust that has influenced the model since the last human-verified input, and decides what a sensitive tool call does while that trust is `untrusted`. Web, browser, MCP, channel, recalled-memory, unwritten-file, delegated-work, and untrusted bus input lower the level; only a person's own message clears it, never a scheduled trigger. A `tools/pre-execute` listener asks for approval or refuses external sends and writes, egress and environment widening, credential use, capability installs, memory writes, and shared Space writes. Choose it when an Agent reads content its operator did not write and holds outward tools.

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
| `sinkTools` | `environment`; shell tools with `sandbox_permissions` above the default; `capability_request`; `plugin_manager`; the shared-write tools of workspace, Canti, data, and team; `memory_remember` with `requestVerified` | Rules that make named tools sinks, optionally selected by an argument value. |
| `mcpSink` | `external-send` | Sink class of an MCP tool that its provider did not attest as read-only; `none` disables the rule. |
| `untrustedTools` | web, browser, computer, channel, feed, message, and MCP resource tools; workflow, job, terminal, team-memory, and session-search results | Tool names or `*` patterns whose results are untrusted. |
| `memoryRecallTools`, `fileReadTools`, `fileWriteTools`, `fileEditTools`, `pathArguments` | `memory_recall`; `read`, `read_image`, `grep`, `glob`; `write`; `edit`; `file_path`, `path` | Tools whose results carry a recalled-fact trust or a file label, and the argument names that hold a path. |
| `fileCommandRules` | `str_replace_editor`: `view` reads, `create` writes, other commands edit | Tools whose operation argument selects read, write, or edit. |
| `shellTools`, `shellEgressCommands` | `bash`, `pwsh`, `terminal_send`, `run_code`; `curl`, `wget`, `ssh`, `scp`, `rsync`, `git push`, and similar | Tools whose text argument is shell or program text, and the commands in that text that make the call an `external-write` sink. |
| `maxApprovalArgumentChars` | `100000` | Longest argument JSON a human is shown in a taint approval; a longer call is refused with a request to split it. |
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

When `ctx.agentBus` is mounted, the package registers a trust source so the bus stamps `trust: ctx.taint.envelopeTrust(session)` on each envelope it sends from a Session, and the recipient inherits the sender's taint; an envelope without a stamp is untrusted. When `ctx.autonomy` is mounted, the package registers a sink gate so the autonomy gate and taint ask one question.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**State.** The `taint` Session projection folds the log: an admitted message lowers the level to its input trust (`inputTrustOf` of autonomy; a bus envelope is untrusted unless stamped `internal`), a message that is a person's own input resets it (scheduled triggers and unstamped work runs are `internal` and never reset it), and each `plugin:taint/observed` record lowers it to the recorded trust. Records carry the tool name, call id, and rule, never content, and they are ignorable plugin records, so older readers skip them. An unreadable record counts as untrusted, so damage never raises trust. A resumed or forked Session folds to the same state.

**Labels.** `tools/result` labels each result: a registered labeler first (the bus tools label thread reads), then MCP results, `untrustedTools` patterns, recalled facts (the lowest fact trust, read from `trustFloor`), file reads, and shell text. A file the Agent wrote takes the writer's label (`untrusted` when written while tainted, otherwise `internal`); a partial edit keeps the lower label; a file the Agent did not write is untrusted unless under `trustedFileRoots`. Paths are canonical, so a symbolic link names the same label as its target; a search without a path covers the working directory and takes the lowest label below it. `untrusted` labels are stored in the `taint_file` domain and never evicted, so they survive a restart; `internal` labels are in memory, bounded by `maxTrackedFiles`, and an evicted one reads as unlabeled. A call stamped by the gate records the level its arguments were derived under (`labelOf`), and `memory_remember` stores the lowest of that and the current level.

**Shell.** The files that shell or program text opens cannot be tracked, so the package is conservative: text that names a file is judged like a read of it, and text that builds paths at run time (`$`, backquotes, `*`, `?`, `eval`, `source`, `xargs`) is untrusted whenever any file is labeled untrusted. A program run through `run_code` reads files through tool calls, which are labeled one by one.

**Sink gate.** The `tools/pre-execute` listener calls `next()` first for allow and approve, so earlier denials still apply. Under taint it classifies a call (registered classifiers, then `sinkTools`, then the unattested-MCP rule) and applies the class policy: `allow` continues, `refuse` returns a typed denial naming the cause tool and the safe next step, and `approve` returns an `ask` decision that the approval service answers inline or through the human-inbox answerer. The question shows the whole call and is marked as needing its own decision, so no standing inbox allowance answers it and its answer stores none. When autonomy is mounted, the autonomy gate asks that question itself and taint does not ask again; a `refuse` policy denies the call before any charter change. A call whose arguments exceed `maxApprovalArgumentChars` is refused. The decision is made in the executor, so a tool schema or prompt cannot bypass it.

**Egress.** After each state change, and before each call and result of a tainted Session, `egress.setTainted(environmentId, tainted, reason)` is called for the active leases of the Session or its bound resident, so an environment leased after the taint is marked too. Loading the plugin re-marks every tainted Session from its log. Marks are tracked per Session, so one Session's verified input cannot clear an environment another Session still taints, and the package never clears a mark it did not set. Disposing the plugin or a Session clears the marks it set.

**Failure.** If a record cannot be appended, the Session stays untrusted in memory until a verified message arrives, and the failure is logged. An egress service failure is logged and does not weaken the gate.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.taint`: state, labels, sink gate, egress signal |
| [`src/projection.ts`](src/projection.ts) | The `taint` Session projection |
| [`src/config.ts`](src/config.ts) | Config schema and `resolve` defaults |
| [`src/egress.ts`](src/egress.ts) | Per-Session egress marks |
| [`src/files.ts`](src/files.ts) | File labels and canonical paths |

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

This package registers no prompt text and no model tools. A refused sink call returns a tool error with name `TaintSinkRefused` and code `TAINT_SINK_REFUSED` that names the tool, its sink class, the tool whose result carried untrusted input, and the next step (ask the user to send a new message). An approved-by-ask call shows the approval question, which carries the whole call, and, when rejected, the standard rejection result.

#### Token effect

Zero direct token effect on prompts or tool schemas. A refusal or rejection adds one short tool result.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Approval is inline only.** Outside a foreground turn the `approve` policy uses the existing approval path (the human-inbox answerer for residents); an inbox continuation that resumes the call after a later decision belongs to S8-2.
- **Tool arguments are labeled, not traced.** `labelOf` records the taint a call ran under; the package does not track which argument bytes came from which input.
- **Shell and program file access is judged by its text.** Text that names or may build the path of an untrusted file counts as reading it, so harmless commands can be labeled untrusted while an untrusted file exists; a command that reads through a path built elsewhere in an earlier call is not seen.
- **Evicted internal labels read as unlabeled.** Past `maxTrackedFiles` the oldest `internal` label is dropped, so that file reads as untrusted unless under `trustedFileRoots`; `untrusted` labels are kept.
- **A lease taken inside the running call is marked from the next gate or result.** The environments service emits no lease event, so an environment first leased by the very call that uses it is marked `strict` only after that call.
- **Only the Session controller records an owner prompt.** A prompt that enters through the CLI, the SDK, or ACP without the controller is not an owner entry and does not clear taint.
- **External subagent backends return through untrusted message delivery.** Their output is untrusted because it arrives as a delivered message; the package does not look inside the backend.
- **`bus_list_threads` is untrusted.** Thread topics are chosen by senders, so a list always lowers the level; a thread read is as trusted as its least trusted envelope.
- **Harness context is internal.** After the first model request of a turn the level is at most `internal`, so an internal recall or file read adds no record.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
