---
description: "Autonomy matrix enforcement for resident agents: tool action classes, the tools/pre-execute gate, and out-of-level actions as inbox drafts or approvals."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-autonomy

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

Choose it to keep resident tool calls under current Host authorization. An archived resident’s bound Session stays subject to policy and cannot run tools. With permission presets mounted, ordinary Work Sessions also use the risk policy. A call of a sensitive class is decided by the permission mode (see below). Where it reaches a person, the person decides that one call, also with approval policy `never`; remembered patterns and stored allowances cannot cover it, and the confirmation grants no standing scope. Agent-less calls continue through the tool runtime.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-autonomy'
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
| `maxApprovalArgumentChars` | 100000 | Longest argument JSON text a human can be asked to approve. An approval item and the draft of a high-risk call carry the whole text, so a longer call fails with `AUTONOMY_APPROVAL_UNREVIEWABLE`. |
| `maxRefusalsInRow` | 5 | Refused calls in a row after which a run that a trigger started, such as an automation rule, ends. The run history says why. |
| `continuationTtlMinutes` | 1440 | Minutes an unanswered inbox item of a suspended activation stays open before it expires. See [Continuations](#continuations). |
| `verifyHumanPrompts` | `false` | Whether a prompt the Host owner submits in a resident's own thread lifts the untrusted-input limit for that turn while the Session log holds no unverified input. See [Input trust](#input-trust). |

The plugin requires `tools`, `sessions`, `storageDomain`, `residentBindings`, `residentCharters`, `residentControls`, `residents`, and `workingDirectory`. Loading without `residentToolPolicy` fails with `AutonomyPolicySeatMissing`, because the resident plugin mounts that seat only with `requireToolPolicy: true`. The plugin installs enforcement before publishing its services. Removing the resident policy seat withdraws enforcement and both services. The reverse mismatch, `requireToolPolicy: true` with this plugin absent, denies every bound resident call with "Resident tool policy is unavailable." With `humanInbox` and `residents` mounted it also registers the inbox port itself.

Set `requireToolPolicy: true` on the `resident` plugin so bound calls stay denied until this plugin is mounted.

### Using the service

`ctx.autonomyCaps.lower({ residentId, sessionId, reason })` stores a persistent L1 cap after rechecking the exact observed Session binding and live resident. Every action admission and tool body rechecks the current cap, including previously approved calls. `capOf(residentId)` reads it. `release(residentId, approval)` requires a verified human editor of the current persona page; failed verification keeps the cap. Caps survive Host restarts in the `autonomy_cap` storage domain. Descendant Sessions resolve the nearest bound ancestor for the charter and cap at both pre-execute and body entry; an unavailable or cyclic parent chain refuses authorization. A run whose trigger, budget, or persistent cap sets a ceiling is never treated as Full access: the matrix and the lowest ceiling decide.

`ctx.autonomy` is an `AutonomyService`:

| Method | Purpose |
|---|---|
| `declare(toolName, actionClass)` | Gives a tool its action class; the disposer removes it. |
| `registerClassifier(classifier)` | Classifies dynamically, for example an MCP server's class from the app center; asked before declarations. The classifier receives the calling resident and the Agent's resolved definition. |
| `registerWriteScope(resolver)` | Adds directories to lexical draft classification. |
| `registerInbox(port)` | Provides `postDraft`, `postReport`, and `describeApproval`; the plugin registers one over `ctx.humanInbox` when it is mounted. Only one provider can be active. The `humanInbox` port returns the existing open draft for the same resident, tool and arguments instead of posting a duplicate. |
| `turnToken(session)` | Captures the current committed turn’s token before a producer can wait. |
| `bindTurn(session, token, limits)` | Sets duty and task limits and resets trust for the captured turn. |
| `turnUntrusted(session)` | Reads whether the turn has no verified input, so every level is capped at L1; `memory_remember` uses it to choose the stored trust. |
| `requestMemoryConfirmation(request)` / `registerMemoryConfirmation(handler)` | Posts a `memory-confirmation` proposal to the resident's human recipients, and registers the one function that applies an approved item; `tool-memory` registers it to replace the fact with a `verified` copy. | The item takes the same approver rule and urgency screening as an `approval`, and the request is refused while no handler is registered.
| `noteInput(session, token, trust)` | Records the current Host producer’s decision for the captured turn. Only `verified` lifts the L1 cap. |
| `classify(agent, toolName, input, charter)` | Returns `{ kind: 'class', actionClass }` or `{ kind: 'scope-violation', reason }`. |
| `approvalScopes(residentId, toolName, input)` | Lists the lifetimes a human may choose for one approval: `once` and `always` for a sensitive call, otherwise every scope. A tool that only its definition classifies is judged by the default class, which is sensitive. |
| `evaluate(agent, toolName, input, charter, effect?)` | Returns every level that produced the effective level. An attested `read` uses the read class; an attested `write` never does. |
| `inbox()` | Returns the registered inbox port, if any. |

Allowances (`ctx.autonomyAllowances`) are stored grants with `once`, `session`, `hour` and `always` scopes, kept in the `autonomy_allowances` table of the `autonomy_cap` domain (version 2). A person's answer for the rest of the Session or from now on is stored with the keys of the approved call (`matcher.kind: 'similar'`), for example `bash:gh pr`, `files:/tmp/report`, `web:example.com`, `local:files` or `tool:<name>`. It covers a later call only when every part of that call has a covered key, so a second command behind `&&` still asks. Ordinary Sessions keep such answers for their folder in the `autonomy_smart_policy` domain. Storing an answer also settles similar questions that already wait in the same Session. An `hour` allowance is bound to the operation or arguments that were approved. A call of a sensitive class, and a sink of class `credential-use` or `capability-install` named by a sink gate (`registerSinkGate`, used by taint), is asked each time and its answer stores nothing. The Remote namespace `autonomyAllowance` lists allowances and takes them back for owners and administrators of the Space; `listAnswers` and `withdrawAnswer` also serve the answers given in ordinary Sessions, for the owner only, and Settings › Notifications & permissions shows them. An expiry sweep ends lapsed `hour` allowances. A `once` allowance of an approved draft that names no Session covers one call in any Session of the agent.

A call at the highest risk (tier 3) is asked every time; only a `once` allowance bound to the exact arguments covers it. The exceptions are a plain file change in a folder outside the workspace, a push without force to one remote repository, and sending data to one host, which a person may allow for that folder, repository, or host. A home directory, a folder right below the root, start-up files and system folders are excluded.

In `Approve for me` a model decides in the place of the person. The gate goes through these steps: a question for what the safety floor names; refusals of a policy; classes that a policy leaves to a person; stored answers; plainly harmless calls (tier 0 and 1: reading, changing files of the workspace, tests and builds), which run at once — a shell command only when it is one of the few plain forms in [shell-instant.ts](src/shell-instant.ts); and for every other call, at any risk, the reviewer registered through `registerContextualReviewer` ([auto-review](../auto-review/README.md)). The rules do not decide such a call. They give the reviewer facts about it, such as that a command publishes a package or opens a key, and the reviewer weighs them against what the person asked for. A person is asked when the reviewer says so. When it gives no clear answer, or none is mounted, everyday work such as an install or a deleted build folder runs inside the sandbox and the rest asks. After text written by others was read, the reviewer is told, and only local file work and plain page reads run without it. Command-line agents get the same decision through `decideHarnessAction`.

In `Ask for approval`, reading, searching, plain page reads, and edits of the working directory run without a question; the rest asks. Where nobody can be asked (approval policy `never` outside Full access) the Session is read-only: reads and searches run, and the refusal says so and how to switch. `Full access` asks nothing, except for what the safety floor names, a deployment's own rules, and a sensitive call that the reviewer refers to a person after text from outside was read. The safety floor names wiping or overwriting a disk or partition, recursive deletion of a root, system, or home folder, also through a loop, and fork bombs; in cmd and PowerShell forms it also names deleting backups, the boot configuration, or a whole registry hive, and an encoded command that cannot be read.

What is still refused, and why: a `never` class such as a payment, which only the person completes; a `deny` rule of the deployment; a call outside a resident's write scopes; a level 0 that a charter, duty, task, or cap sets on a resident, which only a person lifts (`AUTONOMY_L0`); a tool without a verified execution capability or a plugin permission; and a triggered run whose token limit is used up (`AUTONOMY_BUDGET`), which is a spend limit and reported as one. Text read again from the provider's cache does not count towards that limit. Tokens of the subagents that the run started do; after a restart of Orsus they are counted from zero again.

A trigger may carry the permission a person chose for its work, as an automation rule does. That permission then sets the levels, the Session's permission preset, and the sandbox instead of the resident's own levels; it is read from the trigger message in the Session log, so it holds after a restart. It is the rule's choice and not the agent's: while the service writes it, `appliesPermission(session)` answers true, so no listener keeps it as the agent's level. In "Ask for approval", an edit of the working directory that also asks for Full access is asked about.

`decideHarnessAction` puts what a command-line agent asks for through the same rules. For an agent's Session, that Session's mode, history, and lasting answers apply. For a run without a Session (`run`), the run's mode applies, its `task` is what the reviewer takes as instructions, `for this session` lasts for the run, and `from now on` belongs to the run's folder, as for ordinary Sessions there. When the rules are not available, a person is asked one time.

Every call a lasting choice answers is logged on the Session with `source: 'allowance'` and, when known, `by`: the person who granted it. That is the person the answerer reported, else the Session's sole owner when a card answered without naming anyone. An open inbox approval that a new allowance covers is recorded as approved by that allowance and its grantor. When no member can be named, the allowance stores no `by`, the log entry carries none, and the allowance closes no open inbox item.

Remembered patterns and work allowances of a Session end when another job starts in it (`endsSessionGrants` of [core/session](../../core/session/README.md)).

<a id="understand-the-implementation"></a>
## Understand the implementation

### Plugin permissions

A tool provider attests its own definitions with [`ctx.tools.attestEffect()`](../../core/tools/README.md): the owning plugin id and the `read` or `write` effect, per call where arguments decide it. The charter's `capabilities.pluginPermissions` governs each attested call:

| Permission | Attested read | Attested write |
|---|---|---|
| plugin missing from a stored map | `AUTONOMY_PLUGIN_UNAVAILABLE` | `AUTONOMY_PLUGIN_UNAVAILABLE` |
| `read` | by autonomy level | refused without a draft |
| `ask` | by autonomy level | by autonomy level, after a human approves the inbox item of this call |
| `write` | by autonomy level | by autonomy level |

An agent stored without a map has `read` for every plugin. A tool of the resident's own records, attested as `intrinsic`, needs no entry. An unattested definition, a copy of an attested one, or a definition whose `execute` was replaced never runs: it becomes a draft, or fails with `AUTONOMY_UNSUPPORTED` without an inbox.

| Plugin id | Read | Write |
|---|---|---|
| `@moonweaveai/orsus-tool-fs` | `read`, `read_image` | `write`, `edit` |
| `@moonweaveai/orsus-tool-fs-search` | `grep`, `glob` | |
| `@moonweaveai/orsus-tool-str-replace-editor` | `view` command | other commands |
| `@moonweaveai/orsus-tool-bash`, `-pwsh`, and the `-persistent` variants | | every command |
| `@moonweaveai/orsus-tool-web` | `web_search`, `web_fetch` | |
| `@moonweaveai/orsus-tool-todo` | | `todo_write` |
| `@moonweaveai/orsus-tool-skill` | `skill` | |
| `@moonweaveai/orsus-experimental-tool-memory` | `memory_recall` | `memory_remember`, `memory_request_forget` |
| `mcp:<server>` | | every tool; server read-only hints are ignored |
| intrinsic | `resident_charter_read` | |

An `ask` approval covers one call: its Session, call id, tool, and SHA-256 of the arguments, together with the charter revision, level, permission, and provider lease. It is spent at the first body entry. An answer from another approval answerer does not satisfy `ask`. Rejection, expiry, cancellation, the `never` approval policy, or a missing inbox or approval service leaves the call unexecuted. A call waiting when the Host stops does not run later; the inbox expires its item at the next start.

A definition that the resident tool policy has admitted for the calling Session, such as the page tools of a Space task run, needs no plugin permission and no definition attestation. Its admission declares each tool's effect: a read is evaluated as `read` and a write as `write-domain` against the charter, duty, task, and persistent caps, availability, and trigger budgets, both before execution and at body entry. L0 refuses with `AUTONOMY_L0`; L1 refuses reads and writes with `AUTONOMY_TASK_L1` and drafts nothing; L2 asks through the same approval flow as other governed calls, and L3 requires a delivered report. The untrusted-input L1 cap does not apply to these calls: a task run's prompt is never a verified owner prompt, and the admission already limits what the call reaches. A tool that commits after its body started calls `residentToolPolicy.recheck`, which refuses when the level fell, the charter changed, or the resident became unavailable. `residentToolPolicy.permits` reports whether the charter and persistent cap alone allow an effect at L2 or higher; it cannot predict duty or task limits. Every other tool in that Session follows the ordinary rules.

<a id="input-trust"></a>
### Input trust

With `verifyHumanPrompts: true`, a turn of a resident's own thread (not a child or fork Session) becomes verified when it appends a `user` message that meets all of these conditions:

- **Owner entry.** The source holds `ownerEntry`. The Session Controller records it only when an owner Peer without an endpoint limit calls the `session/prompt` Remote method itself, and only for resident-bound Sessions. In-process calls to `sessionController.prompt()`, also from inside another Remote method, do not record it, although they write the same `user` source with a request id. Editing a queued prompt in any other way removes it.
- **Who qualifies.** The one qualifying principal is the Host `owner`, the Peer of the local application and of its launch-token connections. Residents have no separate owner identity at the connection layer. A principal of any other kind is recorded as `principal` and does not qualify. Space sign-in and watchdog Peers carry the `owner` principal with a fixed endpoint list, and do not qualify.
- **No quotation.** No text of the message contains `[CHAT CONTEXT]`, on any line or position.
- **Clean history.** The Session log holds no unverified user message, in this turn or any earlier one, including inherited and replaced events. The `residentInputTrust` Session projection derives this from the log, so it survives restart and resume. Without the Session projection registry, no prompt verifies. Once unverified input arrives, no later prompt in that Session verifies; start a new thread to work with verified prompts.

Host context messages leave trust unchanged. Any other message, including chat deliveries, duty triggers, agent messages, job notifications, injected memory, and recovery relays, is unverified input. Tool results do not lower trust: a file or page that a verified turn reads can carry instructions that run with the verified level. A recalled `untrusted` memory fact is the exception: `memory_recall` calls `noteInput(…, 'untrusted')`, which caps the rest of that turn at L1. A duty trigger whose trust is `internal` is internal input and verifies nothing; `verified` and an unlabeled workspace trigger are verified, and `untrusted` or an external source without `verified` stays untrusted. Plugin code runs inside the Host and is trusted not to write `ownerEntry` itself. `noteInput` remains the decision of a Host producer and does not consult the history.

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
| Everything else, including MCP tools without a declared class | `external-send` (sensitive; see below) |

Stage 2 classes (`STAGE2_ACTION_CLASSES`) come from tool declarations (`declare`) or from rules on the call: `environment` with `request_change` or `restore`, `image_generate`, `image_edit`, `speech_synthesize`, `capability_request`, and `campaign` with `package`. Each class has a policy that `registerActionClass` stores and `actionClassPolicy` reads.

| Kind | Classes | Rule |
|---|---|---|
| `routine` | `media-generate` (bounded by spend), `commerce-stage` (bounded by write-domain) | The level of the bounding charter class applies. |
| `sensitive` | `environment-widen`, `environment-destroy`, `egress-widen` (external-send), `capability-install`, `external-send`, `calendar-accept` (message-human), `publish`, `deploy`, `hardware-flash` (merge-deploy) | `Approve for me`: the reviewer lets run what the person asked for or what clearly belongs to it, and refers a real high risk to a person. `Full access`: runs; after text from outside was read, the reviewer judges it first. `Ask for approval`, and a resident with its own autonomy matrix instead of a named permission: a person decides each call. An approval stores no allowance. Where a person must decide and there is no inbox, the call fails with `AUTONOMY_NO_INBOX`. A call whose arguments exceed `maxApprovalArgumentChars` fails with `AUTONOMY_APPROVAL_UNREVIEWABLE`, also when an unattended activation would hold it. |
| `never` | `trade`, `payment`, `transfer`, `purchase-confirm` | Denied with `AUTONOMY_NEVER_CLASS` at every level, also after an approval. `registerActionClass` rejects another kind for them with `AutonomyNeverClassChanged`. |

`external-send` is both a charter class and a sensitive class: the charter level still bounds the call, and the permission mode decides who judges each call, as for every sensitive class. It applies to a tool that declares `external-send` (for example `connector_send`) and to an undeclared tool that has no effect lease and may write, such as an MCP tool whose server declares no class. An undeclared tool keeps the level-bound class without a per-call decision when it holds an effect lease, runs under a task owner's admission, or is read-only by its MCP annotations or its name. A provider that wants no per-call decision for a tool declares a routine class for it. `registerActionClass` rejects a sensitive class registered as `routine` with `AutonomySensitiveClassRelaxed`; a sensitive class may still change its bounding charter class or become `never`.

Draft classification checks path spelling against the current working directory and registered roots. Shell pattern matches can miss indirect commands. Tool and backend authorization must establish confinement at the operation that changes external state.

### Levels

The effective level is the lowest of the charter, duty, task, and persistent resident cap limits. Unknown or untrusted input caps it at L1. A scope violation denies the call before level policy applies.

| Level | Result |
|---|---|
| L0 | Deny with `AUTONOMY_L0`. |
| L1 | Save a draft with `AUTONOMY_DRAFTED` when the inbox is available. A missing inbox or write failure denies execution. The approval policy `never` denies it with `AUTONOMY_POLICY_DENIED`, because it accepts no approval. |
| L2 | Request one-time approval for an attested call. |
| L3 | Execute an attested call after the body check and post a `brief` report to the inbox. Without an inbox the call is denied before it starts. A report that cannot be stored is logged and noted in the tool result. If a wrapper throws after the body and skips post-execute, the `tools/result` observer posts the report or logs `AUTONOMY_REPORT_FAILED` at error level. |
| L4 | Execute an attested call after the body check. An `ask` write still needs its approval. |

Unattested tools remain drafts or denials even at L4. Resident `run_code` is denied. Use native presentation for resident Agents.

<a id="continuations"></a>
### Continuations

An activation bound to a duty has no human waiting. With a `humanInbox` provider that implements `suspendToolCall` and `consumeContinuation`, a call of such an activation that needs an approval (a call the reviewer or a sensitive class refers to a person, or a level that drafts or asks) is held instead of asked inline: the inbox stores an approval item with a continuation (activation id, tool, and the SHA-256 of the arguments text) and the call fails with `AUTONOMY_SUSPENDED`. The item's body gives the reason and, when the turn carried untrusted input, the line "The turn carried untrusted input.". The same argument limit applies as for an inline approval. The resumed call’s approval audit records the original Inbox text. On approval the originating Session is woken with an instruction to repeat the identical call, and `consume` admits it at most once: the use is spent when the gate admits the call, so a refusal at the body check after that (the charter changed meanwhile) or a Host stop between the two does not restore it, and the next repeat is held again. A changed argument, a repeat, a rejection, an expiry, and an approval older than the inbox's `continuationGrantMinutes` suspend the call again. The approval stores no allowance. A foreground approval creates no continuation; a resident's foreground approval still appears as an ordinary approval item.

### Seams

`tools/pre-execute` handles drafts and approvals; its own refusals (MCP server, plugin access, level 0, no inbox, an unreviewable call) come before it calls `next()`, so later listeners never run for a call that autonomy refuses. `tools.guardBody()` checks the exact durable resident binding, current charter, live turn authority, the resolved definition’s effect lease, the plugin permission, and the approved arguments. The policy denies without drafting when the Session has detached or a tracked turn’s latest committed event has yet to reach the autonomy observer. Each grant is spent at most once. A provider must own its registration and dispose it when the definition or its authority changes. When a draft is stored, or an unattended activation holds an inbox approval, for an external send from a turn that carried untrusted input, the plugin emits `autonomy/untrusted-send-drafted` with the resident id, Session id, and tool name; the watchdog records it as an incident. `registerSinkGate` lets a provider such as taint name calls that need a decision for a reason outside the level; `sinkAskOf` combines the gates (a refusal wins), `noteSinkApproved` and `sinkApproved` let the provider see that a human approved the call.

<a id="further-exploration"></a>
## Further Exploration

- [`resident`](../resident/README.md) owns the charter, action classes, and policy caps.
- [`duty`](../duty/README.md) admits the turns this package limits.

<a id="model-experience"></a>
## Model Experience

### Tool denials

#### What the model sees

A refusal under plugin permissions names the plugin and reports that it is unavailable (`AUTONOMY_PLUGIN_UNAVAILABLE`). A draft result carries the code `AUTONOMY_DRAFTED`, names its inbox id, and says the action did not run. An L3 result whose report failed ends with a notice containing `AUTONOMY_REPORT_FAILED`. A tool error reports a refusal, scope violation, unavailable resident authority, or unsupported execution capability. A call of a `never` class fails with `AUTONOMY_NEVER_CLASS` and says the owner completes it. A call of an unattended activation that needs an approval fails with `AUTONOMY_SUSPENDED`, says it was held in the inbox, and tells the model to end the turn; after approval the identical repeated call returns its own tool result. Approval must come through the Host approval service.

#### Token effect

None until a call is rejected; each rejection adds one short tool error.

#### KV Cache effect

No prompt text is added, so the cached prefix is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

This package’s execution policy depends on the mounted Host providers.

- A Session of an agent that no rule started takes the agent's stored permission again when it is reopened after a restart, also over a mode that a person who does not manage the Space chose for that Session.
- **Draft delivery** requires `humanInbox` and a recipient (a charter human or `fallbackApprovers`), or another provider registered through `registerInbox`.
- **Duty and task authority** require a live Host producer. The package treats historical source fields as untrusted. A committed turn end or Session detach invalidates the token. A turn-stopping listener can steer another step in the same turn, so it does not invalidate the token.
- **Effects describe the tool, not its reach.** Confinement of files, processes, and network stays with the provider's sandbox. A read changes no stored state that the user or an agent relies on, but it can send its arguments off the Host: `web_search` and `web_fetch` send queries and URLs to the search provider and the addressed server, and `memory_recall` sends its query to the configured embedding service. A read-only agent can therefore disclose data this way.
- **MCP server allow list.** Before any level, lease, or read classification, every MCP tool call and every `list_mcp_resources`, `list_mcp_resource_templates`, and `read_mcp_resource` call is checked against the charter's `mcpServers`. A server outside the list, or a resource call without a `server` argument, is refused with `AUTONOMY_PLUGIN_UNAVAILABLE`; a charter without a capability selection has no list. A call to any other registered tool that the charter hides from the agent is refused with the same code and stores no draft, because no approval could make the agent run it.
- **Not runnable by residents** are unattested tools, including `run_code`, subagent and workflow delegation, agent messaging, job, schedule, LSP, terminal, browser, and task tools. MCP resource tools run under the charter's MCP server allow list. A deployment that presents tools only through PTC leaves residents without tools.
- **Turn trust covers input messages only.** Tool results read inside a verified turn do not lower trust. A resident with shell or code access that can reach the local Host's owner credential could submit a prompt as the owner; confine such access with the sandbox.
- **L3 reports** follow the body invocation and are not durable across a process stop between the body and the report, so an executed write can lack its report; the Session log still records the call.
- **Turn authority.** Duty admission calls `applyTriggerLimits` for a trigger that carries ceilings, and `decideExternal` answers external automation actions. No producer calls `bindTurn`. A turn stays untrusted and capped at L1, where reads are drafted too, unless `verifyHumanPrompts` is on and the prompt qualifies, or a Host producer calls `noteInput`.
- **Continuations resume by a repeated call.** The model must repeat the identical call after the wake instruction; the package cannot run a held call itself, and a model that changes an argument gets a new item. Only the originating Session is woken, never another thread of the resident. A Session that is running a turn is woken when it next goes idle, while the grant lasts; the wait is held in memory, so an approval that lands while the Host is stopped, or a Session that cannot be reopened, is not woken. The approved item stays usable until the grant lapses, so the next repeat of the identical call still runs once.
- **Session use policies** registered with `registerUsePolicy` now also see the operation `execute-tool` at every tool invocation by an Agent and must accept it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
