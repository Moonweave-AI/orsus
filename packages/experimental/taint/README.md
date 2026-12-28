---
description: "Per-Session taint state and sink gating: the lowest trust that influenced the model since the last human-verified input, and an approve or refuse decision for sensitive operations while it is untrusted."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-taint

English | [中文](README.zh.md)

## Summary

Tracks, for each Session, the lowest trust that has influenced the model since the last human-verified input, and decides what a tool call does while that trust is `untrusted`. Untrusted sources such as web, browser, MCP, channel, feed, recalled-memory, and bus input lower the level; only a person's own verified message clears it, never a scheduled trigger. While untrusted, a call runs without approval only when its tool is attested read-only or named in exact `routineTools`; every sink and every unclassified tool asks for a fresh human decision or is refused. Choose it when untrusted content meets outward tools.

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

Choose this package when an Agent mixes untrusted input with tools that can send, write, install, widen access, or spend. It requires `ctx.tools`, `ctx.sessionProjections`, and `ctx.storageDomain`; when mounted, it also uses `ctx.approval`, `ctx.egress`, `ctx.environments`, `ctx.residentBindings`, `ctx.residentMaintenance`, `ctx.skills`, `ctx.workingDirectory`, `ctx.humanInbox`, `ctx.autonomy`, `ctx.agentBus`, and `ctx.sessions`. The gate applies to every Agent of the Host, not only residents.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-taint'
  config:
    sinks:
      external-send: approve
      egress-widen: refuse
```

| Field | Default | Meaning |
|---|---|---|
| `sinks` | see below | Policy per sink class while the turn is untrusted: `allow`, `approve`, or `refuse`. Every omitted field takes its default from `resolveTaintSpec()`. |
| `sinkTools` | `environment` (`request_change`, `restore`); outbound fetch/search/feed/MCP resource tools as `external-send`; shell, terminal, and code tools (`bash`, `pwsh`, `terminal_send`, `run_code`) as `external-write` (and `environment-widen` when shell tools, `write`, or `edit` ask in `sandbox_permissions` for wider access than the Session has); `capability_request`; `plugin_manager` mutations (`capability-install`) and `review_update` (`external-send`); shared-write tools; `memory_remember` with `requestVerified` | Rules that make named tools sinks, optionally selected by an argument value; evaluated before any read shortcut. |
| `mcpSink` | `external-send` | Sink class of an MCP tool that its provider did not attest as read-only; `none` disables the rule. |
| `untrustedTools` | web, browser, computer, channel, feed, message, plugin-market, and MCP resource tools; workflow, job-output, terminal-read, team-memory, session-query, compacted-history recall (`history_recall`), Zotero read, mail and calendar connector read and search, Space, data-query, project-graph, and workspace read tools | Tool names or `*` patterns whose results are untrusted. A list you set replaces these defaults, so it must also name the outside-content tools (`zotero_read`, `connector_read`, `connector_search`, `history_recall`, `web_fetch`, and the others above). |
| `routineTools` | exact names of shipped local file, session-local, local read-only query, and local job/terminal/child control tools, plus non-sink actions of `environment`, `plugin_manager`, `memory_remember`, and `memory_request_forget` | Exact tool names (no `*` wildcards) that run without a decision under taint when no sink or path rule selects them. |
| `memoryRecallTools`, `fileReadTools`, `fileWriteTools`, `fileEditTools`, `pathArguments` | `memory_recall`; `read`, `read_image`, `grep`, `glob`; `write`; `edit`; `file_path`, `path` | Tools whose results carry a recalled-fact trust or a file label, and the argument names that hold a path. |
| `fileCommandRules` | `str_replace_editor`: `view` reads, `create` writes, other commands edit | Tools whose operation argument selects read, write, or edit. |
| `shellTools` | `bash`, `pwsh`, `terminal_send`, `run_code` (`dynamic: true`) | Tools whose text argument is shell, terminal, or program text; tainted executions may write any file under the working directory, and `dynamic: true` results are always untrusted. |
| `maxApprovalArgumentChars` | `100000` | Longest argument JSON a human is shown in a taint approval; a longer call is refused with a request to split it. |
| `trustedFileRoots`, `maxTrackedFiles` | `[]`, `10000` | Absolute Host directories whose unwritten files count as `internal` (never applied inside leased environments), and the maximum `internal` file labels kept in memory. |
| `signalEgress` | `true` | Whether a tainted Session switches the egress of its leased environments to `strict`. |

Every sink class defaults to `approve`; no default refuses. `refuse` applies only where a deployment configures it. Full permission passes `approve` sinks, except for calls of a connected app; a configured `refuse` still applies. A call of a sensitive class, such as a publication, is first judged by the reviewer of the autonomy policy when the Session is untrusted. The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-taint) lists every accepted field. An invalid name, pattern, rule, root, or limit fails at load before anything registers.

### Tool classification under taint

While a Session is untrusted, sink rules run first: registered classifiers, `sinkTools`, and workspace-escape or skill-definition path gates (`write`, `edit`, `str_replace_editor`, and `working_directory` outside the Session workspace as `external-write`; writes to `.agents/skills`, `.claude/skills`, or `.dsh/skills` as `capability-install`). Any tool whose arguments can reach a remote host — including `web_fetch`, `web_search`, `feed_read`, `feed_search`, `canti_feed_read`, `canti_feed_search`, and MCP resource tools — is an `external-send` sink under taint even when attested read-only. Only after sink checks pass does a tool run without approval when its provider attested `effect: 'read'` through `ctx.tools.attestEffect`, a classifier returned `'routine'` (an answer that never lifts a call that `sinkTools` or a path rule names), or its exact name is in `routineTools` (wildcards are rejected at load). Any other tool — including tools registered after load, external subagent backends, and unclassified Space or workforce mutators — is classified as `unclassified-tool` and follows the sink policy. In a Session that a person set to Full access, sinks with the `approve` policy run without this question; `refuse` sinks and calls that come from an MCP app stay gated, and connected apps still ask by their own rule.

Shipped routine groups in `routineTools` use exact names only and cover local file tools (`read`, `read_image`, `glob`, `grep`, `lsp`, `write`, `edit`, `str_replace_editor`, `working_directory`), session-local tools (`todo_write`, `create_goal`, `get_goal`, `update_goal`, `ask_user_question`, `exit_plan_mode`, `present`, `skill`, `load_workspace_dependencies`), local read-only query and observer tools (`list_agents`, `list_subagent_models`, `job_list`, `job_output`, `schedule_list`, `terminal_list`, `terminal_read`, `cordis_inspect_list`, `cordis_inspect_query`, `resident_charter_read`, `memory_recall`, `query_team_memory`, `session_search`, `session_event_read`, `session_event_search`, `session_event_trace`, `session_trace`, `history_recall`, `bus_list_threads`, `bus_thread_read`, `space_list`, `space_read`, `space_collaborators`, `workspace_get`, `workspace_list`, `workspace_activity`, `canti_space_query`, `canti_team_query`, `canti_project_query`, `canti_task_query`, `canti_agent_observe`, `canti_content_read`, `canti_content_find`, `feed_list`, `feed_sources`, `data_tree_query`, `data_history_query`, `data_object_read`, `data_reference_resolve`, `data_change_observe`, `project_execution_next`, `project_graph_overview`, `project_graph_expand`, `project_graph_path`, `project_graph_inspect`, `project_graph_changes`, `team_task_get`, `team_task_list`, `wait_agent`), local job/terminal/child controls (`job_kill`, `interrupt_agent`, `terminal_close`, `terminal_signal`), and non-sink actions of `environment`, `plugin_manager`, `memory_remember`, and `memory_request_forget`.

A plugin classifies its own tools by attesting read-only tools with `ctx.tools.attestEffect(definition, { plugin, effect: 'read' })` or by calling `ctx.taint.registerSinkClassifier` (returning a sink class for sensitive calls, `'routine'` for safe local calls, or `undefined` to defer). Because `ctx.taint` is a Cordis `Service`, registrations made through `registerSinkClassifier` and `registerResultLabeler` dispose automatically when the calling plugin unloads. A classifier and a labeler receive the calling `agent` and `callId` with the tool name, input, and attested effect. `ctx.taint.registerSinkDescriber((call, sink) => ({ en, zh }))` names the action in the approval question (`<en> was requested after the agent read ...`); an optional `approvalScope: { en, zh }` sentence is appended to state what approving also permits. Without a description the question names the tool and sink class. A labeler answering `verified` for a result keeps that result from lowering the turn, which a tool-name rule in `untrustedTools` would otherwise do.

### Reading the state and extending the rules

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-experimental-taint'

declare const ctx: Context
declare const session: Session

const state = ctx.taint.stateOf(session)
if (state.level === 'untrusted') console.log(`untrusted since ${state.cause?.ref ?? 'unrecorded input'}`)

const dispose = ctx.taint.registerSinkClassifier((call) => {
  if (call.toolName === 'vault_read') return 'credential-use'
  if (call.toolName === 'vault_status') return 'routine'
  return undefined
})
dispose()
```

When `ctx.agentBus` is mounted, the package registers a trust source so the bus stamps `trust: ctx.taint.envelopeTrust(session)` on each envelope it sends from a Session, and the recipient inherits the sender's taint; an envelope without a stamp is untrusted. When `ctx.autonomy` is mounted, the package registers a sink gate so the autonomy gate and taint ask one question.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**State.** The `taint` Session projection folds the log: an admitted message lowers the level to its input trust (`inputTrustOf` of autonomy; a bus envelope is untrusted unless stamped `internal`, an `agent:` chat relay is always untrusted, a `space-chat` or `work` message without `trust: 'verified'` is untrusted, and `skill-catalog` or `skill-invocation` messages stamped `trust: 'untrusted'` by the pre-step skill check lower taint), a message that is a person's own verified input resets it (scheduled triggers are `internal` and never reset it), and each `plugin:taint/observed` record lowers it to the recorded trust. For a bound resident whose stored `selfSummaryTrust` is `untrusted`, rendering the resident's self-summary lowers Session taint (holding a fail-closed in-memory mark until the observation record commits). Records carry the tool name, call id, and rule, never content, and they are ignorable plugin records, so older readers skip them. An unreadable record counts as untrusted, so damage never raises trust. A resumed or forked Session folds to the same state.

**Labels.** `tools/result` labels each result: a registered labeler first (the bus tools label thread reads), then MCP results, `untrustedTools` patterns, recalled facts and episodes (the lowest trust, read from `trustFloor`), `skill` tool results checked against their backing skill directory in `FileLabels`, file reads, and shell text. File labels are keyed per individual filesystem scope (`host` or each leased environment id separately, never a joined list) and canonical path; reads take the lowest trust across all active scopes, writes and tree taints mark every active scope, and Host symlink resolution (`realpathSync`) runs only on Host paths, never on environment paths. A file the Agent wrote takes the writer's label (`untrusted` when written while tainted, otherwise `internal`); a partial edit keeps the lower label; a file the Agent did not write is untrusted unless under a Host `trustedFileRoots` entry. A search without a path covers the working directory and takes the lowest label below it. `untrusted` file and tree labels are stored in the `taint_file` domain and never evicted, so they survive a restart; `internal` labels are in memory, bounded by `maxTrackedFiles`, and an evicted one reads as unlabeled. A call stamped by the gate records the level its arguments were derived under (`labelOf`), and `memory_remember` stores the lowest of that and the current level.

**Shell and programs.** Under taint, `bash`, `pwsh`, `terminal_send`, and `run_code` are `external-write` sinks (and `environment-widen` when asking for wider access than the Session has) because arbitrary shell or program text can reach the network or external targets. Any tainted shell or program call that executes — even if it exits with an error after running — taints the working directory tree (`taintTree`), `args.workdir` when present, the Session workspace root, any enclosing Host `trustedFileRoots` root, and any out-of-`cwd` path token (including `../` parent trees), so later reads stay untrusted until a clean whole-file write replaces the file; a denied or rejected call that never runs does not taint those trees. For reads, shell text that names an untrusted file (resolved against `args.workdir ?? cwd`) is judged like a read of it, indirection (`~`, `$`, backquotes, `*`, `?`, `eval`, `source`, `xargs`) is labeled untrusted unconditionally, and `dynamic: true` runtimes such as `run_code` (whose `NodePtcRuntime` grants direct `node:fs` access) always label their results untrusted.

**Sink gate.** The `tools/pre-execute` listener registers with `prepend: true` so no other listener answers a tainted sink call first, and it calls `next()` first for allow and approve, so later denials still apply. A later `ask` (for example from a PreToolUse hook) is not an approval of the taint decision: the gate replaces it with its own fresh ask, which carries that listener's reason after the taint text. A `tools/execute` listener refuses to dispatch a sink call whose gate never ran because a listener ahead of it answered `allow` or `ask` without delegating. Under taint the gate classifies a call in order: registered classifiers' sink classes, `sinkTools`, workspace-escape and skill-definition path rules (each path segment drops default-ignorable code points such as U+200C, which HFS+ ignores, and is folded with NFKC, full case folding, and NFKC again, and a path under an existing skill directory is matched by device and inode, so spellings such as `ſkills` or fullwidth letters match too; a pre-existing dangling symbolic link is followed to its target, both the path as written and its target are checked, and a link cycle or an over-long link chain asks), a classifier's `'routine'` answer (a later classifier's sink class still wins), MCP attestation, then `effect === 'read'` or exact `routineTools`, else `unclassified-tool`. It then applies the class policy: `allow` continues, `refuse` returns a typed denial naming the cause tool and the safe next step, and `approve` registers `ctx.approval.requireFreshApproval(sessionId, callId)` and returns an `ask` decision answered inline or through the human-inbox answerer. `freshApproval: true` is persisted on inbox items, excludes the call from `ApprovalService.unblockForSession` (so `danger-full-access` and `setPolicy('never')` never auto-allow it), omits `pluginId` and hides multi-use scopes in `ui-approval`, `workspace-comms`, and `InlineApprovalBar`, makes `human-inbox.decide` reject non-`once` scopes, and excludes the item from `approveOpenMatching` and `autonomy`'s `disposeAsyncCredits`. If describing the approval to the inbox fails, the call is refused fail-closed. A call whose arguments exceed `maxApprovalArgumentChars` is refused. A call whose `origin` is `mcp-app` (forwarded from an MCP App iframe by `ctx.mcpApps.callTool`) is decided as if the Session were untrusted whatever its level, with the cause `an MCP App`; its stamped label is `untrusted`, and its MCP result lowers the Session like any other MCP result. An explicit `allow` sink policy for the call's class, or `mcpSink: none`, also lets MCP App calls run without asking. The decision is made in the executor, so a tool schema or prompt cannot bypass it. With `ctx.autonomy` mounted, an `approve` decision goes to the autonomy gate: in `Approve for me` it lets the reviewer decide with the notice that outside text was read, and only `credential-use` and `capability-install` always ask a person.

**Egress.** After each state change, and before each call and result of a tainted Session, `egress.setTainted(environmentId, tainted, reason)` is called for the active leases of the Session or its bound resident, so an environment leased after the taint is marked too. Loading the plugin re-marks every tainted Session from its log. Marks are tracked per Session, so one Session's verified input cannot clear an environment another Session still taints, and the package never clears a mark it did not set. Disposing the plugin or a Session clears the marks it set.

**Lifecycle and failure.** If `taint` unloads while opening the `taint_file` storage domain, the domain is closed in the error path before rethrowing so it is never left reserved. If a Session observation record cannot be appended, the Session stays untrusted in memory until a verified message arrives, and the failure is logged. An egress service failure is logged and does not weaken the gate.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.taint`: state, labels, sink gate, egress signal |
| [`src/projection.ts`](src/projection.ts) | The `taint` Session projection |
| [`src/config.ts`](src/config.ts) | Config schema and `resolveTaintSpec` defaults |
| [`src/egress.ts`](src/egress.ts) | Per-Session egress marks |
| [`src/files.ts`](src/files.ts) | Scoped file and tree labels, Host canonical paths |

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

This package registers no prompt text and no model tools. A refused sink call returns a tool error with name `TaintSinkRefused` and code `TAINT_SINK_REFUSED` that names the tool, its sink class, the tool whose result carried untrusted input, and says to go on without it or to tell the person. An approved-by-ask call shows the approval question, which carries the whole call, and, when rejected, the standard rejection result.

#### Token effect

Zero direct token effect on prompts or tool schemas. A refusal or rejection adds one short tool result.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Approval is inline only.** Outside a foreground turn the `approve` policy uses the existing approval path (the human-inbox answerer for residents); an inbox continuation that resumes the call after a later decision belongs to S8-2.
- **Tool arguments are labeled, not traced.** `labelOf` records the taint a call ran under; the package does not track which argument bytes came from which input.
- **`lsp` hover text is untrusted.** A hover returns doc-comment text from whichever file defines the symbol, which the result does not name, so every hover with text lowers the level; locations results hold only URIs and ranges and do not.
- **Skill directories are a fixed name list.** Writes to `.agents|.claude|.dsh/skills` are gated with case, Unicode compatibility, and normalization spellings folded, but a `customSkillDirs` entry of the skill provider inside the workspace is not gated as `capability-install`; the skill it holds is still read as untrusted when the agent wrote it.
- **Shell destinations in other trusted roots are not tracked.** A human-approved tainted shell call labels only the trees that contain `cwd`, `workdir`, or the workspace root, and out-of-`cwd` path tokens as files; a file written under another `trustedFileRoots` entry through a persistent shell `cd`, a terminal opened with its own `cwd`, or a `$VAR` path can read as `internal`.
- **A listener ahead of the gate gets a dispatch refusal, not an approval.** When another plugin registers a `tools/pre-execute` listener with `prepend: true` after this one and answers a tainted sink call without delegating, the call is refused at dispatch with `TaintSinkUngated`; it is never run on that listener's answer.
- **Shell and program file tracking is conservative.** Tainted shell and `run_code` calls taint the working directory, `workdir`, workspace root, any enclosing Host `trustedFileRoots` root, and out-of-`cwd` path tokens (requiring a clean whole-file write to relabel a file `internal`), indirection tokens are always untrusted, and `dynamic: true` runtimes always produce untrusted results; symlinks inside remote or container environments cannot be resolved by the Host.
- **Evicted internal labels read as unlabeled.** Past `maxTrackedFiles` the oldest `internal` label is dropped, so that file reads as untrusted unless under a Host `trustedFileRoots` entry; `untrusted` file and tree labels are kept durably.
- **A lease taken inside the running call is marked from the next gate or result.** The environments service emits no lease event, so an environment first leased by the very call that uses it is marked `strict` only after that call.
- **Only the Session controller records an owner prompt.** A prompt that enters through the CLI, the SDK, or ACP without the controller is not an owner entry and does not clear taint.
- **A path through two pre-existing symbolic links is classified as resolved at call time.** When the first link resolves only after a later write in the same call, the gate classifies the path by what it resolves to before the call runs, so the destination reached after that write can differ from the one classified.
- **Incomplete Host path resolution is reported as `capability-install`.** When the Host cannot fully resolve a path, the call is classified as `capability-install` and asked about; that classification is reported before any `external-write` classification.
- **Agent-less tool executions pass through.** `ctx.taint` tracks per-Session state, so direct `ctx.tools.execute` calls with `exec.agent === undefined` have no Session to inspect.
- **External subagent backends are gated outbound and untrusted inbound.** Outbound delegation to an unclassified subagent tool asks under taint (`unclassified-tool`), and inbound returns arrive as untrusted delivered messages.
- **Recalled history is untrusted as a whole.** Every `history_recall` result lowers the level to `untrusted`, including a recall of a segment that held only person-written and harness text; the package does not compute the lowest trust of the recalled events, because the log keeps no per-event label for tool results from before this package was mounted. A tool whose provider neither attests its output here nor registers a labeler keeps the level unchanged, so a plugin that returns outside content must add its name to `untrustedTools` or register a labeler.
- **`bus_list_threads` and empty `bus_thread_read` are untrusted.** Thread topics are chosen by senders, so a list or empty thread always lowers the level; a non-empty thread read is `internal` only when every envelope carries an `internal` stamp.
- **Harness context is internal.** After the first model request of a turn the level is at most `internal`, so an internal recall or file read adds no record.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
