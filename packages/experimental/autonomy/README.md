---
description: "Autonomy matrix enforcement for resident agents: tool action classes, the tools/pre-execute gate, and out-of-level actions as inbox drafts or approvals."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-autonomy

English | [中文](README.zh.md)

## Summary

`ctx.autonomy` checks resident tool calls against the charter, duty, task, and current input trust. A resident call runs only when the tool's provider attests its effect and the agent's plugin permission allows that effect. Unattested tools are drafted or rejected. The tool runtime rechecks authorization at the body entry.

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

Choose it to keep resident tool calls under current Host authorization. An archived resident’s bound Session stays subject to policy and cannot run tools. Ordinary Agents without a resident binding and agent-less calls continue through the tool runtime.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-autonomy'
  config:
    mergeDeployPatterns:
      - '\bgit\b[^;&|\n]*?\b(?:push|merge)\b'
      - '\bdeploy\b'
```

| Field | Default | Meaning |
|---|---|---|
| `mergeDeployPatterns` | git push/merge, `gh pr merge`/`release`/`workflow run`, package publish, `docker push`, `kubectl apply/rollout/delete`, `terraform apply`, `deploy` | Case-insensitive regular expressions. A shell command matching one is `merge-deploy`. An invalid expression fails at load with `AutonomyConfigInvalid`. |
| `fallbackApprovers` | none | Principals that receive drafts and reports of a resident whose charter escalation names no human. |
| `maxArgumentChars` | 2000 | Longest argument JSON text stored in a draft or report body; longer text is truncated with its original length. |
| `maxApprovalArgumentChars` | 100000 | Longest argument JSON text a human can be asked to approve. An approval item carries the whole text, so a longer call fails with `AUTONOMY_APPROVAL_UNREVIEWABLE`. |
| `verifyHumanPrompts` | `true` | Whether an authenticated human prompt in a resident's own thread lifts the untrusted-input limit for that turn. See [Input trust](#input-trust). |

The plugin requires `tools`, `sessions`, `storageDomain`, `residentBindings`, `residentCharters`, `residentControls`, `residents`, and `workingDirectory`. Loading without `residentToolPolicy` fails with `AutonomyPolicySeatMissing`, because the resident plugin mounts that seat only with `requireToolPolicy: true`. The plugin installs enforcement before publishing its services. Removing the resident policy seat withdraws enforcement and both services. The reverse mismatch, `requireToolPolicy: true` with this plugin absent, denies every bound resident call with "Resident tool policy is unavailable." With `humanInbox` and `residents` mounted it also registers the inbox port itself.

Set `requireToolPolicy: true` on the `resident` plugin so bound calls stay denied until this plugin is mounted.

### Using the service

`ctx.autonomyCaps.lower({ residentId, sessionId, reason })` stores a persistent L1 cap after rechecking the exact observed Session binding and live resident. Every action admission and tool body rechecks the current cap, including previously approved calls. `capOf(residentId)` reads it. `release(residentId, approval)` requires a verified human editor of the current persona page; failed verification keeps the cap. Caps survive Host restarts in the `autonomy_cap` storage domain. Descendant Sessions resolve the nearest bound ancestor for the charter and cap at both pre-execute and body entry; an unavailable or cyclic parent chain refuses authorization.

`ctx.autonomy` is an `AutonomyService`:

| Method | Purpose |
|---|---|
| `declare(toolName, actionClass)` | Gives a tool its action class; the disposer removes it. |
| `registerClassifier(classifier)` | Classifies dynamically, for example an MCP server's class from the app center; asked before declarations. The classifier receives the calling resident and the Agent's resolved definition. |
| `registerWriteScope(resolver)` | Adds directories to lexical draft classification. |
| `registerInbox(port)` | Provides `postDraft`, `postReport`, and `describeApproval`; the plugin registers one over `ctx.humanInbox` when it is mounted. Only one provider can be active. The `humanInbox` port returns the existing open draft for the same resident, tool and arguments instead of posting a duplicate. |
| `turnToken(session)` | Captures the current committed turn’s token before a producer can wait. |
| `bindTurn(session, token, limits)` | Sets duty and task limits and resets trust for the captured turn. |
| `noteInput(session, token, trust)` | Records the current Host producer’s decision for the captured turn. Only `verified` lifts the L1 cap. |
| `classify(agent, toolName, input, charter)` | Returns `{ kind: 'class', actionClass }` or `{ kind: 'scope-violation', reason }`. |
| `evaluate(agent, toolName, input, charter, effect?)` | Returns every level that produced the effective level. An attested `read` uses the read class; an attested `write` never does. |
| `inbox()` | Returns the registered inbox port, if any. |

<a id="understand-the-implementation"></a>
## Understand the implementation

### Plugin permissions

A tool provider attests its own definitions with [`ctx.tools.attestEffect()`](../../core/tools/README.md): the owning plugin id and the `read` or `write` effect, per call where arguments decide it. The charter's `capabilities.pluginPermissions` governs each attested call:

| Permission | Attested read | Attested write |
|---|---|---|
| plugin missing from a stored map | `AUTONOMY_PLUGIN_UNAVAILABLE` | `AUTONOMY_PLUGIN_UNAVAILABLE` |
| `read` | by autonomy level | `AUTONOMY_PLUGIN_READ_ONLY`, without a draft |
| `ask` | by autonomy level | by autonomy level, after a human approves the inbox item of this call |
| `write` | by autonomy level | by autonomy level |

An agent stored without a map has `read` for every plugin. A tool of the resident's own records, attested as `intrinsic`, needs no entry. An unattested definition, a copy of an attested one, or a definition whose `execute` was replaced never runs: it becomes a draft, or fails with `AUTONOMY_UNSUPPORTED` without an inbox.

| Plugin id | Read | Write |
|---|---|---|
| `@moonweaveai/dsh-tool-fs` | `read`, `read_image` | `write`, `edit` |
| `@moonweaveai/dsh-tool-fs-search` | `grep`, `glob` | |
| `@moonweaveai/dsh-tool-str-replace-editor` | `view` command | other commands |
| `@moonweaveai/dsh-tool-bash`, `-pwsh`, and the `-persistent` variants | | every command |
| `@moonweaveai/dsh-tool-web` | `web_search`, `web_fetch` | |
| `@moonweaveai/dsh-tool-todo` | | `todo_write` |
| `@moonweaveai/dsh-tool-skill` | `skill` | |
| `@moonweaveai/dsh-experimental-tool-memory` | `memory_recall` | `memory_remember`, `memory_request_forget` |
| `mcp:<server>` | | every tool; server read-only hints are ignored |
| intrinsic | `resident_charter_read` | |

An `ask` approval covers one call: its Session, call id, tool, and SHA-256 of the arguments, together with the charter revision, level, permission, and provider lease. It is spent at the first body entry. An answer from another approval answerer does not satisfy `ask`. Rejection, expiry, cancellation, the `never` approval policy, or a missing inbox or approval service leaves the call unexecuted. A call waiting when the Host stops does not run later; the inbox expires its item at the next start.

### Input trust

With `verifyHumanPrompts`, a turn of a resident's own thread (not a child or fork Session) becomes verified when it appends a `user` message that carries a request id, which only the session prompt Remote writes, and quotes no `[CHAT CONTEXT]` block. Host context messages leave trust unchanged. Any other message source, including chat deliveries, duty triggers, agent messages, job notifications, and recovery relays, taints the turn until it ends. `noteInput` remains the decision of a Host producer.

### Classification

The class selects the charter level. An attested read uses the read class. For other calls the following classification applies. Names, dynamic classifiers, declarations, and path checks grant no execution authority.

| Calls | Class |
|---|---|
| `write`, `edit`, `str_replace_editor` (not `view`) inside the permitted directories | `write-domain` |
| The same outside them, or without a readable path | scope violation |
| `bash`, `pwsh` matching a merge/deploy pattern with a permitted working directory | `merge-deploy` |
| Other shell commands with a permitted working directory | `write-domain` |
| Shell commands with a working directory outside the permitted directories | scope violation |
| `read`, `read_image`, `grep`, `glob`, `web_search`, `web_fetch`, `str_replace_editor view` | `read` |
| `todo_write` | `task` |
| Everything else, including MCP tools without a declared class | `external-send` |

Draft classification checks path spelling against the current working directory and registered roots. Shell pattern matches can miss indirect commands. Tool and backend authorization must establish confinement at the operation that changes external state.

### Levels

The effective level is the lowest of the charter, duty, task, and persistent resident cap limits. Unknown or untrusted input caps it at L1. A scope violation denies the call before level policy applies.

| Level | Result |
|---|---|
| L0 | Deny with `AUTONOMY_L0`. |
| L1 | Save a draft with `AUTONOMY_DRAFTED` when the inbox is available. A missing inbox or write failure denies execution. |
| L2 | Request one-time approval for an attested call. |
| L3 | Execute an attested call after the body check and post a `brief` report to the inbox. Without an inbox the call is denied before it starts. A report that cannot be stored is logged and noted in the tool result. If a wrapper throws after the body and skips post-execute, the `tools/result` observer posts the report or logs `AUTONOMY_REPORT_FAILED` at error level. |
| L4 | Execute an attested call after the body check. An `ask` write still needs its approval. |

Unattested tools remain drafts or denials even at L4. Resident `run_code` is denied. Use native presentation for resident Agents.

### Seams

`tools/pre-execute` handles drafts and approvals. `tools.guardBody()` checks the exact durable resident binding, current charter, live turn authority, the resolved definition’s effect lease, the plugin permission, and the approved arguments. The policy denies without drafting when the Session has detached or a tracked turn’s latest committed event has yet to reach the autonomy observer. Each grant is spent at most once. A provider must own its registration and dispose it when the definition or its authority changes. When a draft is stored for an external send from a turn that carried untrusted input, the plugin emits `autonomy/untrusted-send-drafted` with the resident id, Session id, and tool name; the watchdog records it as an incident.

<a id="further-exploration"></a>
## Further Exploration

- [`resident`](../resident/README.md) owns the charter, action classes, and policy caps.
- [`duty`](../duty/README.md) admits the turns this package limits.

<a id="model-experience"></a>
## Model Experience

### Tool denials

#### What the model sees

A refusal under plugin permissions names the plugin and says whether it is unavailable (`AUTONOMY_PLUGIN_UNAVAILABLE`) or read-only (`AUTONOMY_PLUGIN_READ_ONLY`). A draft result carries the code `AUTONOMY_DRAFTED`, names its inbox id, and says the action did not run. An L3 result whose report failed ends with a notice containing `AUTONOMY_REPORT_FAILED`. A tool error reports a refusal, scope violation, unavailable resident authority, or unsupported execution capability. Approval must come through the Host approval service.

#### Token effect

None until a call is rejected; each rejection adds one short tool error.

#### KV Cache effect

No prompt text is added, so the cached prefix is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

This package’s execution policy depends on the mounted Host providers.

- **Draft delivery** requires `humanInbox` and a recipient (a charter human or `fallbackApprovers`), or another provider registered through `registerInbox`.
- **Duty and task authority** require a live Host producer. The package treats historical source fields as untrusted. A committed turn end or Session detach invalidates the token. A turn-stopping listener can steer another step in the same turn, so it does not invalidate the token.
- **Effects describe the tool, not its reach.** Confinement of files, processes, and network stays with the provider's sandbox. `web_search` and `web_fetch` are reads, so a read-only agent can send data in a URL or query.
- **Not runnable by residents** are unattested tools, including `run_code`, subagent and workflow delegation, agent messaging, job, schedule, LSP, terminal, browser, MCP resource, task, workforce, and charter proposal tools. A deployment that presents tools only through PTC leaves residents without tools.
- **Turn trust covers input messages only.** Content that a verified turn reads through a tool, and quoted or untrusted messages from earlier turns that remain in history, do not lower trust. Every signed-in Peer with access to the Session counts as a human.
- **L3 reports** follow the body invocation and are not durable across a process stop between the body and the report, so an executed write can lack its report; the Session log still records the call.
- **Turn authority.** Duty admission calls `applyTriggerLimits` for a trigger that carries ceilings, and `decideExternal` answers external automation actions. No producer calls `bindTurn`, so apart from verified human prompts a turn stays untrusted and capped at L1.
- **Session use policies** registered with `registerUsePolicy` now also see the operation `execute-tool` at every tool invocation by an Agent and must accept it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
