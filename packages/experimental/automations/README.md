---
description: "Space automation engine: triggers, conditions, and data, agent, and external actions with the authorizer rechecked at dispatch."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-automations

English | [中文](README.zh.md)

## Summary

`ctx.automations` stores automation rules and runs them when something happens in a Space. A rule has an authorizing principal, one trigger, optional conditions, and a list of actions. Data actions change records through Space, agent actions ask a resident through duty admission, and external actions call MCP tools, HTTP endpoints, or an A2A peer only after the authorizer approves them. An `a2a-call` passes its resident into the A2A client as `actor`. Choose it when people want a Space to react to record, comment, schedule, or webhook events without a model deciding to act.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Saving a rule retains its revision alongside the new current value. Restoring an earlier revision creates a new revision and requires the displayed current revision.

A rule may carry an optional `binding` naming an organization team or a chat channel. It is catalog metadata: matching, authorization, and dispatch ignore it. An update that omits `binding` keeps it, and `null` clears it.

### When to choose it

Choose it when a page, database, or project should carry rules such as "when a task becomes Done, notify the owner" or "every Monday ask the analyst resident for a summary". Other packages call the service. This package registers tools to create, list and update automations. It registers the `a2a-call`, `mcp-call`, and `http` executors. `a2a-call` calls `ctx.a2aPeers` when that service is present. `mcp-call` calls the tool `ctx.tools` published for a configured MCP server. `http` calls a hostname listed in `httpAllowedHosts`; an empty allowlist denies every host.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-automations'
  config:
    maxRulesPerScope: 100
```

The plugin needs `storageDomain`, `duties`, `humanInbox`, and `spaceRegistry`. Every field has a default.

| Field | Default | Meaning |
|---|---|---|
| `maxRules` | 1000 | Most stored rules. |
| `maxRulesPerScope` | 100 | Most stored rules per scope page. |
| `maxActionsPerRule` | 10 | Most actions in one rule, from 1 to 100. |
| `maxConditionNodes` | 50 | Most condition nodes in one rule, counting groups. |
| `maxConditionDepth` | 4 | Most nested `all` and `any` groups. |
| `maxTextChars` | 8000 | Most characters of one free-text field, such as an instruction or a notification text. |
| `maxArgsChars` | 8000 | Most characters of serialized `mcp-call` arguments. |
| `maxRunsRetained` | 5000 | Most stored runs. The oldest finished runs are removed first. |
| `maxScopeDepth` | 16 | Most ancestors examined when matching a record to a rule's scope page. |
| `loopWindowSeconds` | 60 | Seconds in the window that bounds how often one rule fires for one record. |
| `maxFiresPerRecordInWindow` | 5 | Most times one rule starts for one record in that window; later events are recorded as `skipped`. |
| `scheduleTickSeconds` | 60 | Seconds between checks for `schedule` rules. |
| `agentWaitMinutes` | 60 | Minutes a request to an agent waits while the agent already works on as much as it may. The run stays open and other rules go on. `0` ends the run at once as not taken. |
| `agentRetrySeconds` | 20 | Seconds between two attempts to hand over a waiting request. |
| `scheduleTimeZone` | `''` (Host system zone) | IANA zone stored with a `schedule` rule whose creator names none. |
| `dueScanMinutes` | 15 | Minutes between scans for due records. |
| `maxDueRecordsPerScan` | 500 | Most due records examined for one rule in one scan. |
| `externalTimeoutSeconds` | 30 | Seconds an external executor may run before its call is aborted. |
| `approvalExpiryHours` | 72 | Hours before an approval request for an external action lapses. |
| `failureAlertWindowMinutes` | 1440 | Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. |
| `httpAllowedHosts` | `[]` | Exact hostnames an `http` action may call. Empty denies every host. |
| `httpTimeoutSeconds` | 30 | Seconds before an `http` action is aborted. |
| `httpMaxBodyBytes` | 1000000 | Largest `http` request or response body, in bytes. |
| `httpCredentialRef` | empty | Credential reference sent as a bearer token. Empty sends no credential. |
| `webhookSecrets` | `[]` | `space` and `secret` pairs, secrets of at least 16 characters. A webhook or OneBot request needs one, in `X-Orsus-Webhook-Secret` or as a Bearer token, and reaches only that Space's rules. Members create the secret of their Space on the Automations page (`webhookSecret`); it is kept in `ctx.credentials` and shown once, and only a Space owner or admin replaces it. A OneBot client may sign the body with it instead (`X-Signature`). A request with none of these gets 401. |

### Using the service

The service is an in-process capability for trusted Host plugins. Operations that change a rule take an `AutomationEditor` with the editing principal; the package trusts the caller to pass the real principal.

Pass the logged `AutomationProposalId` to `create` to record approval in the same transaction as the rule and revision. `discardProposal` records an outcome without creating a rule. Each reviewer's first `AutomationProposalDecision` persists even after the rule is deleted.

| Member | Purpose |
|---|---|
| `create` / `update` / `remove` | Manage a stored rule. Only the rule's authorizer may edit it, and that principal must have write access to the scope page. A new rule is disabled unless `enabled` is true. Pass the revision the user read to `update` or `remove` when editing or deleting a displayed rule. The service checks the current authorizer, scope access, and expected revision at the transaction before writing. |
| `get` / `list` | Read one rule or the rules of a scope page, including adapted Space automations. |
| `ingest(event, only?, authorize?)` | Dispatch an `AutomationEvent` to every matching enabled rule and return the runs it produced. `only` limits the rules considered, and `authorize` is called with each matching rule id inside that rule's queue; a false result skips the rule. Repeating an event id for a rule starts no second run. |
| `test(id, event)` | Report whether a sample event matches, whether the conditions pass, which actions would run, and whether any would wait for approval. It writes, delivers, and sends nothing. |
| `runs({ ruleId?, since?, until?, status?, limit?, cursor? })` / `onRun` | Read run history, newest first, or observe stored run changes. `runCursor(run)` gives the cursor after a run. |
| `stats(id)` | A rule's last run and its number of runs in the last 30 days, counted also after old runs are pruned. |
| `registerExecutor(kind, executor)` | Register the provider of one external action kind. The plugin registers `a2a-call`, `mcp-call`, and `http`. Executors can report a missing Cordis service with `missingService()`. One executor per kind. Returns the disposer. |

The package forwards Space changes itself: `space/record-event` becomes `record.created`, `record.status.changed`, `record.property.changed`, `comment.created`, or `record.button`, and `space/comment-mentioned` becomes `mention`. `space/group-message` becomes `chat.message` for the rules whose authorizer is in that group; messages of agents and direct messages are never announced. Owners of records outside Space pages attach them with `attachRecords` and call `ingest`: `workspace-work` does so for tasks, which gives them `record.created`, `record.status.changed`, and `record.due`. `set-property`, `move`, and `assign` change pages only; for such a record their receipt is `skipped`. The HTTP routes produce `webhook` events and, for OneBot, `chat.message`. No shipped package sends `signal` events. A stored `signal` trigger stays readable, and the engine still matches an event that an `ingest` caller supplies; the Web editor does not create one.

When `ctx.tools` is mounted, an agent window has `automation_create`, `automation_list`, and `automation_update`. A rule an agent makes belongs to the member who steers the Session and records its `origin` (Session, and resident when there is one); `list(scopePage, { sessionId, agentId })` reads by that window. `automation_create` asks the member with one approval card (name, when, who, what); the rule is on once they allow it and stays off when nobody can be asked (approval policy `never`) or when it acts on a connected app or other outside service. An `ask-resident` action may name a `page` that receives the result, and the agent step defaults to the calling resident. The engine publishes committed Session tool edits through `onDraftChange` before a rule has any runs. A member reviews and activates it in the card or Automations, with `approveExternal` for standing approval of external actions. Agents can change or delete only disabled rules. Changing the trigger, conditions or actions invalidates standing approval. Agents can run an enabled internal rule once. `dryRun(rule, editor, event?)` says what each action of an unstored rule would do; app calls are prepared and never made. A bound active resident supplies its home Space when the Session has none. A `$local` charter requires a verified organization binding. `automation_list` returns the bound resident id. The `ask-resident` budget counts input and output tokens. A delivered receipt identifies the thread that accepted the instruction. Check its reply for completion. To append unique sources to an existing document, the resident calls `workspace_act` with `appendDocSources` and `{ id, items: [{ sourceUrl, text }] }`. Check `added`, `skipped` and `headRevisionId` for the result.

The channel value `orsus:reply-draft:<group id>` reserves one group for a reply draft. Only a committed human message from that group can start it. Both the authorizer and the agent must belong to the group when the message arrives. The only step asks the agent for a draft at L1 or lower, with the original message and group IDs in its work session. Manual starts, generic event ingestion, and OneBot cannot supply this source. Ordinary channel names and rules without a channel retain their matching behavior.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Rules

A rule holds `scopePage`, `authorizer`, `name`, `trigger`, `conditions`, `actions`, `enabled`, and `revision`. A record event matches a rule when the record is the scope page or lies below it, within `maxScopeDepth` ancestors. An event without a record matches when it names no scope page or the rule's. `scopePage` and `authorizer` never change; create a new rule to move or reassign one. Every change raises `revision`.

| Trigger | Parameters | Event data |
|---|---|---|
| `record.created` | none | none |
| `record.status.changed` | optional `from`, `to` | `from`, `to` |
| `record.property.changed` | `propertyId` | `propertyId`, `from`, `to` |
| `record.due` | `leadMinutes` | `leadMinutes`, `dueAt` |
| `record.button` | `propertyId` | `propertyId` |
| `comment.created`, `mention` | none | none |
| `chat.message` | optional `channel` | `channel` |
| `form.submitted` | optional `formPageId` | `formPageId` |
| `signal` | optional `entity` | `entity` |
| `webhook` | `hook` | `hook` |
| `schedule` | `everyMinutes` | `rule` |
| `integration` | `connection`, `trigger` | `connection`, `trigger`, `title`, `subject`, `url`, `actor`, and the fields of the change |

### Conditions

Conditions are a tree. `all` passes when every child passes, an empty `all` passes, and an empty `any` fails. Leaves are `property` (`eq`, `neq`, `contains`, `gt`, `gte`, `lt`, `lte`, `empty`, `not-empty`; `$status`, `$assignee`, and `$title` name system fields), `member` (the record's `assignee` or `creator`, or the event's `actor`, is in a list), `label` (`any`, `all`, or `none` of the record's labels), and `time-window` (days of the week and minutes of the day in a stated UTC offset; a window whose start is after its end crosses midnight). A test that needs a record the event lacks fails. Conditions that do not pass start no run and leave no record.

### Actions and dispatch

Actions run in order and stop at the first `failed` or `denied` action; later actions get a `skipped` receipt. Runs of one scope page are serialized in arrival order. A finished run with a `failed` action, including one a restart left failed, posts an inbox `alert` with source `automations` to the rule authorizer unless the rule sets `notify: false`. Failed runs share an alert only while it is open and they have the same rule revision, the same `failureAlertWindowMinutes` start window, and the same diagnostics apart from UUIDs, times, long hex ids, and long numbers. A failure after the alert was resolved posts a new one. The alert's title is the rule name and its body is the diagnostics of the first run it reports; the reading client words the heading in its locale. The inbox cannot update a posted item, so the alert shows no count and no later diagnostics; the run history keeps every run. An alert the inbox refuses is reported without changing the run.

| Action | What happens |
|---|---|
| `set-property`, `move`, `assign` | Space performs the change on the event's record as the authorizer. |
| `create-record` | Space creates a `content` or `task` page under `parentId`, or under the scope page. |
| `notify` | An inbox `reminder` item addressed to the listed humans, sent in the authorizer's name. |
| `ask-resident` | A `TriggerEvent` of kind `automation` targets the resident through `ctx.duties.deliver`. The event carries `limits` with `autonomyCap`, `budgetCap`, and `permission` (`ask`, `auto`, or `full`; a step that states none runs as `auto`, "Approve for me"; a reply draft as `ask`). The person chooses it on the rule page; an agent cannot give a rule `full`. Only the owner of this computer or an owner or admin of the Space can save `full`; a rule whose authorizer may not give it runs as `auto`, and the run history says so. A stored `budgetCap` of 65536, the default of earlier releases, is delivered as 2000000. Duty admission drops a budget cap of zero, and `ctx.autonomy` allows no further action once a positive cap is spent, and installs the permission and the token limit through `ctx.autonomy` before follow-up. The event keeps its trust, and record and event text is framed as data. |
| `mcp-call`, `http`, `a2a-call` | See below. |
| `app-call` | Calls `operation` of a connected app through `ctx.integrations`, as the authorizer, under the rules of the connection. `{{event.<field>}}` in `input` is replaced once by the event value and never evaluated. |

Before each action, the engine checks the current rule revision, the record’s ancestry within the rule scope, and the authorizer’s current read access to the source and write access to the scope. Data actions also check write access to their destination, and Space checks access again inside its write queues. A denied action stops the remaining actions in the run. A property change that Space holds for a human preview fails; automation cannot confirm it.

### External actions

Creating a rule with `a2a-call`, enabling it, changing its actions, or saving it while enabled requires `ctx.a2aPeers.sendMessage`. The same applies to `mcp-call` and `ctx.tools.execute`. Switching a rule off, and renaming a rule that stays off, needs neither. If a required service is unavailable, the save rejects with `AutomationServiceUnavailable` (`code: 'service-unavailable'`) and leaves the stored rules and revisions intact. A stored action with a missing service records a failed receipt naming the service when it would run. Restore the service or replace the action to enable the rule.

An external action runs only after `ctx.autonomy` allows it for the rule authorizer. The action class is `external-send`. A resident's allowance comes from its charter; a person has no charter, so only the class policy bounds the rules they authorize. Allowance 0 denies the action, including one with a stored digest. A higher allowance still needs a stored digest from `approveExternal: true` or a fresh inbox approval. Without that approval the engine posts an inbox `approval` item to the authorizer and the receipt is `pending-approval`; the run stays open. The current owners of the rule page's Space also receive the item, so one of them can reject it when the authorizer cannot; the Inbox lets only the authorizer approve it. The engine stores the request and its waiting receipt before the item exists. Rejection or expiry marks the receipt `denied`. A one-time approval applies to the run’s rule revision, and dispatch checks the current rule, authorizer, and page access again. Before the executor runs, the engine stores an execution claim. If the completion commit fails, recovery records the remote outcome as uncertain and does not send the action again unless the executor sets `idempotent`, in which case it retries with the same `idempotencyKey`. Each call receives the rule id, the run id, the authorizer, the key, and an `AbortSignal`. The engine starts no call after shutdown begins, and `close()` waits for every started executor to settle, including one that already timed out. A timeout or abort records that the remote outcome is uncertain. An `a2a-call` passes the action's resident as `actor` and the signal into `ctx.a2aPeers.sendMessage`. An `http` action accepts only `http` and `https` URLs without embedded credentials, and only a hostname on `httpAllowedHosts`. An `mcp-call` uses the public tool name `mcp__<server>__<tool>`.


The engine reads the inbox decision again after indexing the approval, so a decision made while the original run is still saving receipts is processed without restarting. An approved action whose MCP server, A2A peer, or connected app is not available yet, as in the first moments after a start, waits until it is, or until the request expires.

An `app-call` does not use the autonomy gate. The connection decides for each call: a blocked operation is denied, an allowed one runs, and an operation that asks needs either the approval a member gave when saving the rule, bound to the connection, the operation, and the unfilled input, or an Inbox approval that shows the exact content. Changing the trigger, conditions, or actions drops the saved approval. A change made by the connection's own account starts no rule, and an enabled rule keeps its connection watched. Without `ctx.integrations` such a rule cannot be saved, and a stored one reports `unavailable`.

For an operation marked `requireApproval`, a saved approval cannot authorize the call. Each event sends the rendered input, operation and connection to the Inbox. Recovery checks the same preview and a one-time decision by the authorizer. An allowance, changed content or a different input digest stops the call.

`approvalAuthority(itemId)` returns the current authorizer and scope page behind a pending external-action approval, so a decision surface can recheck them.

### Existing Space automations

Space property automations and button triggers appear in `list` and `get` as read-only rules with the id `legacy:<trigger id>` and no actions; `origin.agentId` names the AI member Space mentions in a comment on the row. Space still runs them exactly as before, and the engine never dispatches them, so nothing fires twice. A trigger whose authorization lapsed is listed as disabled.

### Runs

All runs of one rule are delivered to the same resident Session, which takes the rule's name and stays listed in navigation. A run still open while that Session is working counts as running. Each dispatch stores one `automation_run` before any action starts, with receipts per action. A run left `running` by a restart is repaired from its stored receipts on the next start: with none it is `failed`, and a request whose item was never posted becomes a failed receipt. Its actions are not repeated. A separate approval that is still waiting can be settled independently. Outcomes are `succeeded`, `partial`, `failed`, `denied`, `skipped` (loop guard or the `skip` overlap policy), `cancelled` (the `cancel` overlap policy), and `pending-approval`. Each receipt records `durationMs`, and an `ask-resident` receipt records the `sessionId` it started. An `ask-resident` action that admission defers keeps the run successful, because the resident takes it later. One that admission drops counts as failed: the run is `failed`, or `partial` when another action progressed, and the authorizer receives the failure alert. A loop guard limits how often one rule starts for one record in `loopWindowSeconds`. Records created by that rule's `create-record` action share the source record's budget, which stops a cascade of new pages.

An `ask-resident` run stays `running` until the agent's turn ends. A step that names a page succeeds when the page changed, or when the agent calls `automation_nothing_new`, recorded as `nothing-new: <reason>`, or when `appendDocSources` finds every item on the page already, recorded as `already-there`; otherwise it fails as `page-not-written`. The Session projection `automationAgentWork` holds what each delivered request came to.

### Timers

`schedule` rules take one timing: `everyMinutes` (aligned to the epoch), `weekly` (weekdays and a minute of the day at `utcOffsetMinutes`), or a five-field `cron` expression at `utcOffsetMinutes`. A caller may leave `utcOffsetMinutes` out; with no `timeZone` either, the rule is stored in the zone of the rule it replaces, else in `scheduleTimeZone`. A stated `0` is UTC. `weekly` and `cron` may also name an IANA `timeZone`, which then replaces the offset and follows daylight saving: a local time the change repeats fires once and one it skips does not fire that day. The pure `nextFire`, `nextFires`, and `firesBetween` functions compute fire times and are exported from `/types` so an editor previews the same times the engine uses. The engine checks every `scheduleTickSeconds` and fires each slot once; slots missed while the Host was down are not replayed.

`overlap` decides what a new run does while an earlier run of the same rule is still open (running or waiting for approval): `allow` runs both, `skip` records a `skipped` run (the default for schedule triggers), `queue` (the default for other triggers) waits behind the earlier run in the scope's queue, and `cancel` ends the earlier run as `cancelled`, expiring its pending approvals, then runs. `previewRunNow(id)` and `runNow(id, editor, confirmedRevision)` start one run by hand for the authorizer without matching the trigger or conditions; the same authorization, overlap policy, receipts, and approvals apply, and the run records `manualBy`. `ownerAgentRule` and `recurringTaskRule` build the standard rules for an owner agent (`ask-resident` with `autonomyCap`) and a recurring task (`create-record`); `creatingRun(pageId)` finds the run that created a record. When `ctx.humanInbox` is present, `schedule/reminder-delivered` events from `@moonweaveai/orsus-schedule` post a `reminder` inbox item to each reminder participant. `record.due` rules scan the scope page's records every `dueScanMinutes` and fire once per record, due time, and lead.

### Storage

Version 3 of `automation_rule` stores rules, revisions and proposal decisions. Version 3 of `automation_run` stores runs, pending actions by inbox item and `rule_stats` by rule. The optional `runRevision` counter starts at zero on older records. Each recorded run change increments it in the same transaction, including completion and approval decisions. Pruning history leaves the counter intact. Older strict readers cannot open updated counters. Opening a version 1 or 2 store migrates its rows one version at a time.

<a id="further-exploration"></a>
## Further Exploration

- [`space`](../../workspace/space/README.md) provides records, access checks, and the events this package consumes.
- [`duty`](../duty/README.md) admits the triggers that `ask-resident` actions deliver.
- [`human-inbox`](../human-inbox/README.md) holds approval and reminder items.

<a id="model-experience"></a>
## Model Experience

### Automation rules

#### What the model sees

Agents with tool access see automation creation, listing and update declarations. Draft Sessions cannot use tools. A resident that receives an `ask-resident` trigger sees one `duty-trigger` message from the duty package; the text names the rule, the instruction, the requested limits, and the event text inside an untrusted-data frame.

#### Token effect

Each delivered `ask-resident` action adds the text of one trigger message, bounded by the instruction length and a framed event excerpt of about 2000 characters per value. The tool declarations and results also consume tokens.

#### KV Cache effect

The trigger text is appended as a new user message and does not change an already reusable prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- An `ask-resident` action whose ceiling cannot be installed, because `ctx.autonomy` is absent, is dropped. A positive `budgetCap` limits the tokens of the whole run, over every turn that serves it, also after an approval or a restart; once spent, `ctx.autonomy` allows no further action, but a model response already in progress still completes. A run that keeps calling refused tools ends, and its history says whether the token limit or the refusals ended it.
- Deployments must provide `ctx.a2aPeers` to use `a2a-call`. No shipped profile provides it. The Web editor offers agent, notification, HTTP, and MCP actions. `http` fails closed when the credential reference is set and the secret cannot be resolved.
- Space property automations and buttons are listed but cannot be edited through this service.
- A `notify` action sends an inbox reminder, not a Space page notice.
- Text templating of action values is not supported; `set-property` and `notify` use the stored text as written.
- No shipped package sends `form.submitted` events; their owner calls `ingest`.
- Data actions change Space pages only. A rule that a task starts can ask an agent, notify, or call outside, but cannot set a property of the task.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
