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

Choose it when a page, database, or project should carry rules such as "when a task becomes Done, notify the owner" or "every Monday ask the analyst resident for a summary". Other packages call the service. This package registers no model tools. It registers the `a2a-call`, `mcp-call`, and `http` executors. `a2a-call` calls `ctx.a2aPeers` when that service is present. `mcp-call` calls the tool `ctx.tools` published for a configured MCP server. `http` calls a hostname listed in `httpAllowedHosts`; an empty allowlist denies every host.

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
| `dueScanMinutes` | 15 | Minutes between scans for due records. |
| `maxDueRecordsPerScan` | 500 | Most due records examined for one rule in one scan. |
| `externalTimeoutSeconds` | 30 | Seconds an external executor may run before its call is aborted. |
| `approvalExpiryHours` | 72 | Hours before an approval request for an external action lapses. |
| `failureAlertWindowMinutes` | 1440 | Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. |
| `httpAllowedHosts` | `[]` | Exact hostnames an `http` action may call. Empty denies every host. |
| `httpTimeoutSeconds` | 30 | Seconds before an `http` action is aborted. |
| `httpMaxBodyBytes` | 1000000 | Largest `http` request or response body, in bytes. |
| `httpCredentialRef` | empty | Credential reference sent as a bearer token. Empty sends no credential. |

### Using the service

The service is an in-process capability for trusted Host plugins. Operations that change a rule take an `AutomationEditor` with the editing principal; the package trusts the caller to pass the real principal.

Pass the logged `AutomationProposalId` to `create` to record approval in the same transaction as the rule and revision. `discardProposal` records an outcome without creating a rule. Each reviewer's first `AutomationProposalDecision` persists even after the rule is deleted.

| Member | Purpose |
|---|---|
| `create` / `update` / `remove` | Manage a stored rule. Only the rule's authorizer may edit it, and that principal must have write access to the scope page. A new rule is disabled unless `enabled` is true. Pass the revision the user read to `update` or `remove` when editing or deleting a displayed rule. The service checks the current authorizer, scope access, and expected revision at the transaction before writing. |
| `get` / `list` | Read one rule or the rules of a scope page, including adapted Space automations. |
| `ingest(event, only?, authorize?)` | Dispatch an `AutomationEvent` to every matching enabled rule and return the runs it produced. `only` limits the rules considered, and `authorize` is called with each matching rule id inside that rule's queue; a false result skips the rule. Repeating an event id for a rule starts no second run. |
| `test(id, event)` | Report whether a sample event matches, whether the conditions pass, which actions would run, and whether any would wait for approval. It writes, delivers, and sends nothing. |
| `runs({ ruleId, limit })` / `onRun` | Read run history, newest first, or observe stored run changes. |
| `registerExecutor(kind, executor)` | Register the provider of one external action kind. The plugin registers `a2a-call`, `mcp-call`, and `http`. One executor per kind. Returns the disposer. |

The package forwards Space changes itself: `space/record-event` becomes `record.created`, `record.status.changed`, `record.property.changed`, `comment.created`, or `record.button`, and `space/comment-mentioned` becomes `mention`. Owners of other event sources call `ingest` with `chat.message`, `form.submitted`, or `webhook` events. No shipped package sends `signal` events. A stored `signal` trigger stays readable, and the engine still matches an event that an `ingest` caller supplies; the Web editor does not create one.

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

### Conditions

Conditions are a tree. `all` passes when every child passes, an empty `all` passes, and an empty `any` fails. Leaves are `property` (`eq`, `neq`, `contains`, `gt`, `gte`, `lt`, `lte`, `empty`, `not-empty`; `$status`, `$assignee`, and `$title` name system fields), `member` (the record's `assignee` or `creator`, or the event's `actor`, is in a list), `label` (`any`, `all`, or `none` of the record's labels), and `time-window` (days of the week and minutes of the day in a stated UTC offset; a window whose start is after its end crosses midnight). A test that needs a record the event lacks fails. Conditions that do not pass start no run and leave no record.

### Actions and dispatch

Actions run in order and stop at the first `failed` or `denied` action; later actions get a `skipped` receipt. Runs of one scope page are serialized in arrival order. A finished run with a `failed` action, including one a restart left failed, posts an inbox `alert` with source `automations` to the rule authorizer unless the rule sets `notify: false`. Failed runs share an alert only while it is open and they have the same rule revision, the same `failureAlertWindowMinutes` start window, and the same diagnostics apart from UUIDs, times, long hex ids, and long numbers. A failure after the alert was resolved posts a new one. The alert's title is the rule name and its body is the diagnostics of the first run it reports; the reading client words the heading in its locale. The inbox cannot update a posted item, so the alert shows no count and no later diagnostics; the run history keeps every run. An alert the inbox refuses is reported without changing the run.

| Action | What happens |
|---|---|
| `set-property`, `move`, `assign` | Space performs the change on the event's record as the authorizer. |
| `create-record` | Space creates a `content` or `task` page under `parentId`, or under the scope page. |
| `notify` | An inbox `reminder` item addressed to the listed humans, sent in the authorizer's name. |
| `ask-resident` | A `TriggerEvent` of kind `automation` targets the resident through `ctx.duties.deliver`. The event carries `limits` with `autonomyCap` and `budgetCap`. Duty admission drops a budget cap of zero, and `ctx.autonomy` allows no further action once a positive cap is spent, and installs the autonomy ceiling through `ctx.autonomy` before follow-up. The event keeps its trust, and record and event text is framed as data. |
| `mcp-call`, `http`, `a2a-call` | See below. |

Before each action, the engine checks the current rule revision, the record’s ancestry within the rule scope, and the authorizer’s current read access to the source and write access to the scope. Data actions also check write access to their destination, and Space checks access again inside its write queues. A denied action stops the remaining actions in the run. A property change that Space holds for a human preview fails; automation cannot confirm it.

### External actions

An external action runs only after `ctx.autonomy` allows it for the rule authorizer. The action class is `external-send`. Allowance 0 denies the action, including one with a stored digest. A higher allowance still needs a stored digest from `approveExternal: true` or a fresh inbox approval. Without that approval the engine posts an inbox `approval` item to the authorizer and the receipt is `pending-approval`; the run stays open. The current owners of the rule page's Space also receive the item, so one of them can reject it when the authorizer cannot; the Inbox lets only the authorizer approve it. The engine stores the request and its waiting receipt before the item exists. Rejection or expiry marks the receipt `denied`. A one-time approval applies to the run’s rule revision, and dispatch checks the current rule, authorizer, and page access again. Before the executor runs, the engine stores an execution claim. If the completion commit fails, recovery records the remote outcome as uncertain and does not send the action again unless the executor sets `idempotent`, in which case it retries with the same `idempotencyKey`. Each call receives the rule id, the run id, the authorizer, the key, and an `AbortSignal`. The engine starts no call after shutdown begins, and `close()` waits for every started executor to settle, including one that already timed out. A timeout or abort records that the remote outcome is uncertain. An `a2a-call` passes the action's resident as `actor` and the signal into `ctx.a2aPeers.sendMessage`. An `http` action accepts only `http` and `https` URLs without embedded credentials, and only a hostname on `httpAllowedHosts`. An `mcp-call` uses the public tool name `mcp__<server>__<tool>`.


The engine reads the inbox decision again after indexing the approval, so a decision made while the original run is still saving receipts is processed without restarting.

`approvalAuthority(itemId)` returns the current authorizer and scope page behind a pending external-action approval, so a decision surface can recheck them.

### Existing Space automations

Space property automations and button triggers appear in `list` and `get` as read-only rules with the id `legacy:<trigger id>` and no actions; `origin.agentId` names the AI member Space mentions in a comment on the row. Space still runs them exactly as before, and the engine never dispatches them, so nothing fires twice. A trigger whose authorization lapsed is listed as disabled.

### Runs

Each dispatch stores one `automation_run` before any action starts, with receipts per action. A run left `running` by a restart is repaired from its stored receipts on the next start: with none it is `failed`, and a request whose item was never posted becomes a failed receipt. Its actions are not repeated. A separate approval that is still waiting can be settled independently. Outcomes are `succeeded`, `partial`, `failed`, `denied`, `skipped` (loop guard or the `skip` overlap policy), `cancelled` (the `cancel` overlap policy), and `pending-approval`. Each receipt records `durationMs`, and an `ask-resident` receipt records the `sessionId` it started. An `ask-resident` action that admission drops or defers is a receipt status, and the run can still succeed. A loop guard limits how often one rule starts for one record in `loopWindowSeconds`. Records created by that rule's `create-record` action share the source record's budget, which stops a cascade of new pages.

### Timers

`schedule` rules take one timing: `everyMinutes` (aligned to the epoch), `weekly` (weekdays and a minute of the day at `utcOffsetMinutes`), or a five-field `cron` expression at `utcOffsetMinutes`. The pure `nextFire`, `nextFires`, and `firesBetween` functions compute fire times and are exported from `/types` so an editor previews the same times the engine uses. The engine checks every `scheduleTickSeconds` and fires each slot once; slots missed while the Host was down are not replayed.

`overlap` decides what a new run does while an earlier run of the same rule is still open (running or waiting for approval): `allow` runs both, `skip` records a `skipped` run, `queue` (the default) waits behind the earlier run in the scope's queue, and `cancel` ends the earlier run as `cancelled`, expiring its pending approvals, then runs. `previewRunNow(id)` and `runNow(id, editor, confirmedRevision)` start one run by hand for the authorizer without matching the trigger or conditions; the same authorization, overlap policy, receipts, and approvals apply, and the run records `manualBy`. `ownerAgentRule` and `recurringTaskRule` build the standard rules for an owner agent (`ask-resident` with `autonomyCap`) and a recurring task (`create-record`); `creatingRun(pageId)` finds the run that created a record. When `ctx.humanInbox` is present, `schedule/reminder-delivered` events from `@moonweaveai/orsus-schedule` post a `reminder` inbox item to each reminder participant. `record.due` rules scan the scope page's records every `dueScanMinutes` and fire once per record, due time, and lead.

### Storage

The `automation_rule` domain holds `rules` at version 1. The `automation_run` domain holds `runs` and `pending_external`, keyed by inbox item id, at version 2. Opening a version 1 store runs an explicit migration that keeps its rows. A pending row may carry the event trust, the page id, and an execution claim.

<a id="further-exploration"></a>
## Further Exploration

- [`space`](../../workspace/space/README.md) provides records, access checks, and the events this package consumes.
- [`duty`](../duty/README.md) admits the triggers that `ask-resident` actions deliver.
- [`human-inbox`](../human-inbox/README.md) holds approval and reminder items.

<a id="model-experience"></a>
## Model Experience

### Automation rules

#### What the model sees

This package adds no tool declaration and no Session event. A resident that receives an `ask-resident` trigger sees one `duty-trigger` message from the duty package; the text names the rule, the instruction, the requested limits, and the event text inside an untrusted-data frame.

#### Token effect

Each delivered `ask-resident` action adds the text of one trigger message, bounded by the instruction length and a framed event excerpt of about 2000 characters per value. Other actions add no tokens.

#### KV Cache effect

The trigger text is appended as a new user message and does not change an already reusable prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- An `ask-resident` action whose ceiling cannot be installed, because `ctx.autonomy` is absent, is dropped. A positive `budgetCap` counts the tokens the resident's assistant messages report after the ceiling is installed; once spent, `ctx.autonomy` allows no further action, but a model response already in progress still completes.
- No shipped package provides `ctx.a2aPeers`, so `a2a-call` fails unless a deployment supplies it. `mcp-call` fails when `ctx.tools` has no `execute`. `http` fails closed when the credential reference is set and the secret cannot be resolved.
- Space property automations and buttons are listed but cannot be edited through this service.
- A `notify` action sends an inbox reminder, not a Space page notice.
- Text templating of action values is not supported; `set-property` and `notify` use the stored text as written.
- Events for `chat.message`, `form.submitted`, and `webhook` need their owners to call `ingest`.

### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
