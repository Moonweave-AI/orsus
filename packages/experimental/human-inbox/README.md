---
description: "Human inbox for resident agents: items with evidence, human decisions, an append-only audit log, and a terminal approval answerer."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-human-inbox

English | [中文](README.zh.md)

## Summary

`ctx.humanInbox` queues items for humans, records their decisions, and appends every post and decision to an audit log. Resident agents and other packages post drafts, approvals, requisitions, proposals, mentions, assignments, reminders, briefs, and alerts, each with the evidence that justifies it. Only a human recipient can approve, reject, or acknowledge an item. The package also registers the terminal `approval/request` answerer for resident agents. Choose it when autonomous work must wait for a person's decision that stays on record.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose it when a resident's action needs a human decision (an approval, a draft to review, a hire request) or when a resident must tell a human something that should stay in a queue. Other packages post through the Service Definition; the in-package answerer covers the user-approval waterfall.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-human-inbox'
  config:
    approvalTtlMinutes: 1440
    fallbackApprovers:
      - owner
```

The plugin needs `storageDomain`, `residents`, and `residentBindings`.

| Field | Default | Meaning |
|---|---|---|
| `urgencyPhrases` | `urgent`, `immediately`, `right now`, `act now`, `asap`, `do not tell`, `don't tell`, `before anyone notices` | Case-insensitive phrases, compared after Unicode compatibility folding with invisible format characters removed and whitespace runs collapsed; an `approval` item whose title or body contains one is rejected at post (ADV-09). Startup rejects phrases that normalize to blank text. |
| `approvalTtlMinutes` | `1440` | Minutes before an unanswered approval from the answerer expires and is rejected. |
| `continuationGrantMinutes` | `60` | Minutes an approved continuation of a suspended activation stays usable; unused after that, it closes. |
| `expirySweepSeconds` | `30` | Seconds between expiry sweeps of open items. |
| `auditPageSize` | `500` | Records an audit stream read returns when its query sets no `limit`. |
| `auditEnvironmentPathRoots` | `/workspace`, `/home/agent`, `/cache` | Absolute POSIX paths inside environments. Audit text may name a path under one of them (a takeover's touched files); any other absolute path is a Host path. |
| `auditRetentionDays` | unset | Days an audit stream record is kept. The expiry sweep removes older records and always keeps the newest; unset keeps every record. |
| `fallbackApprovers` | `[]` | Principals that receive approvals of a resident whose charter escalation names no human. |

The provider exposes a copy of its configured phrases through the optional read-only `urgencyPhrases` service property so consumers can check other item kinds.

### Using the service

`postSystemAlert({ source, incidentId, to, title, body, basis? })` atomically stores one attributed alert and system audit entry per source and incident id. Concurrent retries return the first stored item, including after a human settles it; they do not duplicate the item or its audit. The trusted calling service must resolve currently authorized human recipients before posting. A failed transaction creates neither record and can be retried with the same id.

| Member | Purpose |
|---|---|
| `post(item)` | Queues an item and returns it with its id, `open` state, and `createdAt`. Rejects invalid fields, blank titles, expiries that are due or past, and pressured approvals. |
| `decide(id, decision, actor, note?, authorize?, scope?)` | Settles an open item as `approved`, `rejected`, or `done`. The actor must be a human the item is addressed to; for an `approval` the actor must also be an approver. An approval records its `scope` (`once`, `session`, `hour`, or `always`; `once` when absent) on the item and its audit entry. |
| `get(id)` / `list(principal, section, page)` | Read one item, or list a human's items newest first with an optional section and state filter. |
| `describeToolApproval(detail)` | Attaches the plugin and arguments to the approval item of one call and returns a claim: `approved()` is true once a human approved that item; `release()` drops the description. |
| `suspendToolCall(suspension)` / `consumeContinuation(query)` | Hold a tool call of an unattended activation as an `approval` item with a continuation, and admit the approved identical call once. See [Continuations](#continuations). |
| `audit(id)` | Reads the item's audit entries in append order. |
| `auditStream.append(record, options?)` / `auditStream.read(query?)` | Append to and read the append-only audit stream. See [Audit stream](#audit-stream). |
| `onChange(listener)` | Observes `posted`, `decided`, `expired`, `reopened`, `rerouted`, `read`, `answered`, `acted`, `deferred`, and `restored` changes; returns a disposer. |
| `answerQuestion(id, answer, actor, bridge)` | Answers an open `question` item through the Host's bridge to `userQuestions.answer`, then settles it as `done`. The bridge accepts only a question the Session continued after its wait ended. |
| `performAction(id, index, actor, perform)` | Runs one action of an open `alert` (a `retry` of a schedule or automation run, or a `reauth`) through the Host's `perform` callback and audits the attempt as `acted`. The item stays open. |
| `setRead(id, read, actor)` / `markAllRead(principal, section?)` | Sets read flags for open items only. Closed items count as read for all recipients, including older records without flags. Flags are per principal and write no audit entry; `list` filters on them with `unread`. |
| `registerApproverPolicy(policy)` | Adds a check that every `approval` decider must pass. Without one, any recipient decides. |

An `approval` item posted by the answerer carries `toolCall`: `sessionId`, `callId`, `toolName`, and, when the requesting policy described the call with `describeToolApproval`, `pluginId` and `arguments` (the complete argument JSON text). An approval UI shows these fields and settles the item with `decide(id, 'approved' | 'rejected', { kind: 'human', principal })`; the decision applies to that call only. The urgency check does not scan `arguments`.

`toolCall.similar` says what a standing answer also allows; items stored without it load unchanged, and a call that needs its own decision never keeps it. For a mirrored Session approval that carries it, an Inbox decision reports its `session` or `always` scope to the asker, which stores the rule; the mirror stores no allowance for the whole tool.

Item kinds are `approval`, `draft`, `requisition`, `proposal`, `mention`, `assignment`, `reminder`, `brief`, `alert`, and `question`. The first four are decided with `approved` or `rejected`; a `question` is answered with `answerQuestion`; the others are acknowledged with `done`. An item carries `to` (recipient principals), `from` (a member), `title`, `body`, `basis`, `section` (default: the kind), `state` (`open`, `approved`, `rejected`, `done`, or `expired`), `createdAt`, and optional `expiresAt`. `basis` holds the evidence shown beside the item: `trigger`, `triage`, `facts` (fact ids), and `diff`.

A package that turns an out-of-level action into a draft posts a `draft` item with its `basis` and waits for `onChange`; it never decides. Agents cannot decide: `decide` refuses any actor that is not a human recipient.

Item kinds also include `question`, which carries the questions of an `ask_user_question` call and, once answered, the answer. A `draft` may carry a structured `draft` payload (`to`, `subject`, `body`), a `proposal` a `review` bridge (`spaceId`, `taskId`, `attemptId`, `sessionId`), and an `alert` its `actions`. An `approval` item may carry a `risk` note whose level comes from the Session's sandbox mode (`read-only` low, `workspace-write` medium, `danger-full-access` high) and never from model text; when the Host's risk policy rated the call, the note also carries its `tier` (0 to 3), which the card shows as `T3`. Every item records which principals have read it in `readBy`. A host-written notice also carries `activity` (`verb`, `actor`, `title`, `meta`) so a client can write its title and body in the reader's language; `title` and `body` hold the English text. An item written by an automation rule or by the autonomy policy carries `wording` for the same purpose: its title and optional body as dictionary keys with parameters. An `approval` item of a workspace action an agent asked for carries `request`: the action name, the request as a dictionary key with parameters, and an optional consequence. An `approval` item a policy described may carry `askedBy`: the action class, autonomy level, permission mode, and which part of the policy asked. A person who switches a Session to Full access approves the Session's open tool requests, except those that need a fresh decision; a rule that starts and switches the Session for its own work approves none.

A settled item stores its verdict as `decision` (`verdict`, `scope`, `by`, `at`). The `scope` of an approved `approval` tells the consumer how far the approval reaches: the inbox itself grants only the waiting call, and the autonomy gate turns `session`, `hour`, and `always` into an allowance or a charter change. A call with `freshApproval: true` (persisted on `toolCall` or supplied via `describeToolApproval`) is never answered by a stored allowance or `approveOpenMatching`, `decide` rejects any scope other than `once` with `InboxDecisionInvalid`, and its decision stores no standing allowance or charter grant. A decided approval is final and has no undo; only a personal `done` acknowledgement reopens. When the decider adds a non-empty note to a decided item written by a resident, the inbox injects the note into that resident's `inbox-decisions` thread as a logged `inbox_decision` user message; a delivery failure is logged and the decision stands. A lasting `scope` on a tool draft is refused with `InboxDecisionInvalid` when nothing could store it: any scope but `once` for a draft a person wrote, and `session` for a draft that names no Session. An item that a stored allowance approved (`approveOpenMatching` with `allowance`) records the person who granted the allowance as `by` and actor, with `storedAllowance: true` on the decision, both audit records, and `source: 'allowance'` on `approval/decided`.

An `approval` may be decided only by an approver: an active owner or admin of the organization Space (`organizationPagesSpace`), an owner of the Space that holds the author's persona page, a human the author's charter escalation names, or a configured fallback approver. Organization approvers also receive every approval. Agents never decide. A package that requests an approval for one person's own accounts names that person with `registerApprovalOwner(owner)`: only they may approve the item, and the other approvers may only reject it. A charter amendment settles an open `approval` of that resident only when the new charter grants the requested tool or preset and the `previous` one did not; any other amendment leaves the request open. A `proposal` in the `memory-confirmation` section takes the same approver rule and the same urgency screening, because its approval raises a stored fact to `verified`.

Host controllers must pass the authenticated human identity to `list` and `decide`. Before returning an item, its audit, or a change notification to a human, the controller must verify that the human is a recipient.

When a human's access may be revoked during a queued decision, the Host controller passes a synchronous authority check to `decide`. Inbox checks it at transaction admission before reading or modifying the item, including before expiring it.

An approval item of risk tier 3, or whose call demands a fresh decision, is decided with the scope `once` only; `decide` refuses any other scope. Without a sign-in an ordinary Session belongs to the organization Space's single active owner. While an account is signed in it belongs to that account when the account is an owner, admin, or member of the Space, and is not mirrored otherwise.

`i18nTextSchema` validates a stored dictionary key with its scalar parameters, for other domains that persist such text.

<a id="understand-the-implementation"></a>
## Understand the implementation

`revokeResident` atomically expires all open decisions authored by the departing resident, retains audit entries, and settles pending approval waiters as rejected. Repetition leaves settled decisions and unrelated reports unchanged. `expireRetiredRequests(triggerPrefix, reason)` expires open decisions whose trigger starts with a non-empty prefix, for requests whose owning process was removed, and settles their approval waiters as rejected.

### Storage

The `inbox_item` storage domain holds the `items` table and the append-only `inbox_audit` table. Each post, decision, or expiry stores the item and its audit entry in one transaction. The audit records the actor, time, and optional note in commit order. Observers receive changes after both records commit. `setLater` updates one recipient’s queue in the same transaction as its deferred or restored audit entry. This change leaves the item’s lifecycle and expiry intact and does not wake approval waiters. `reply` checks the replying human and original sender before storing a new mention and its audit entry.

`snooze` saves a recipient’s wake time with its deferral audit. The item returns to its ordinary section on reads at or after the deadline, including after a restart. `reopen` restores an unexpired `done` acknowledgement by its sole recipient only when the current acknowledgement matches the supplied audit sequence. Its restore entry identifies that acknowledgement. Approvals and rejections are final.

The storage route for `inbox_item` must support atomic batches, as SQLite and single-document JSON do. The plugin fails to load on an unsupported route.

### Expiry

A timer sweeps open items every `expirySweepSeconds`, and `decide` checks the expiry of the item it settles. An expired item is final and is audited with the `system` actor.

### Approval answerer

The `approval/request` listener runs before ordinary approval listeners. It delegates only Agents whose Session chain has no durable resident binding, so a child or fork Session of a resident asks the resident's humans. For a bound resident it posts an `approval` item to the humans in the charter escalation or `fallbackApprovers` and waits for the outcome. It checks the resident before posting and rechecks the binding and resident before returning `allowed-once`.

When the Space registry is mounted, the inbox also adds the current owners of the deciding Space to each open `approval`, `draft`, `requisition`, or `proposal`: when it is posted, after an ownership change, and for stored items at startup. An Agent's request is decided in its persona page's Space. A human's organization escalation is decided in the active Spaces of its first addressee, or of its sender when the addressee has none. Earlier recipients keep the item, and being a recipient grants no authority to decide. Added recipients appear as a `rerouted` change without an audit entry. Other services add their own recipients with `registerRecipientRouter(router)`.

| Event | Answer |
|---|---|
| A human approves | `allowed-once` |
| A human rejects, or the item expires | `rejected` |
| The request is aborted | `cancelled`. If the item was already posted and is still open, it expires with a `system` audit entry. |
| Missing or archived resident, changed binding at grant time, no human recipient, storage failure, or shutdown | `unavailable` |
| The reason contains an urgency phrase | `rejected`; nothing is stored |

<a id="audit-stream"></a>
### Audit stream

The `audit_stream` table of the `inbox_item` domain holds the append-only stream: one record per approval request, decision, expiry, and continuation admission, and the records other packages append through `auditStream.append`. A record has `seq` (1, 2, 3, never reused), `at`, `kind` (`approval`, `egress-decision`, `capability-install`, `environment-lifecycle`, `environment-takeover`, or `environment-control`), `actor`, `subject`, a one-line `summary`, and scalar `detail` fields. The stream has no update or delete operation. An approval record commits in the transaction that changes the item, so the stream and the item cannot disagree after a crash. `append` takes the next sequence number after the newest stored record and refuses with `AuditStreamRewriteRefused` when that record's own `seq` disagrees with its slot, so the order is the same after a Host restart and after retention removed older records. `read` returns records oldest first, filtered by `kind`, `subject`, and `afterSeq`.

`append` refuses a record with `AuditStreamInvalid` when a text is blank or too long, contains a credential value or an absolute Host path, or when a detail field is named like a secret. A path under `auditEnvironmentPathRoots` without `..` segments is not a Host path. A producer that derives a record from untrusted input, such as an egress target, passes `{ redact: true }`: the inbox then replaces credential values with `[redacted-credential]` and Host paths with `[redacted-path]`, cuts over-long text, renames a secret-named detail field to `redacted-field-<n>` with value `[redacted]`, and stores the record, so a hostile value cannot suppress the decision it belongs to. Blank `subject` or `summary` still refuse. An `environment-takeover` record needs `detail.phase` (`started` or `ended`) and `detail.takeoverId`; the `ended` record's `summary` states what the human did. An `environment-control` record needs `detail.operation`, `detail.requestedBy`, and `detail.reason`. Approval records name the item, section, tool, and scope, never the item text or call arguments. The [watchdog](../watchdog/README.md) appends environment lifecycle events and egress decisions from the events they already emit.

<a id="continuations"></a>
### Continuations

`suspendToolCall` posts an `approval` item that carries a continuation: the activation id and the SHA-256 of the call's arguments text. The item stores the complete arguments, and a second suspension of the same Session, tool, and arguments while an item is open returns that item. Nothing waits on it, so the startup sweep leaves open continuation items alone. When a human approves, the item gets a `validUntil` of `continuationGrantMinutes` after the decision. `consumeContinuation` finds the approved item for the same Session, tool, and arguments hash within that window and stores `consumedAt` in the transaction that reads it, with an `acted` audit entry from the `continuation` system actor; a second call finds nothing, also after a Host restart. A rejection, an expiry, and a lapsed window close the continuation. `continuationStateOf` reports `pending`, `ready`, `consumed`, or `closed`. An item posted through `post` cannot carry a continuation.

### Session mirrors

Two listeners with `prepend: true` mirror requests that ordinary Sessions answer in their own UI; they always delegate with `next()`, and an Inbox decision or answer that arrives first settles the request. An `approval/request` of a Session with no resident binding posts an `approval` item with `mirrored: true`, `toolCall`, and the sandbox risk note only to the Session's principal, the sole active owner of the organization Space (no mirror when there is none or several), so private Session text never reaches admins or other owners; the item resolves from the answerer's outcome (a grant approves it, a rejection rejects it, anything else expires it) with a `system` audit entry. A `user-questions/request` posts a `question` item the same way, to that principal alone for an ordinary Session, or to the resident's charter humans and the organization and fallback approvers for a resident, and settles `done` without storing the answer text, which stays in the Session; routers never add recipients to a mirror, so only that principal may answer; a timed question that outlives its wait stays open for `answerQuestion`. While the call waits, `answerQuestion` delivers the answer to it even when no window is open, and withdraws the question card a window still shows; cancelling the call expires the item. `decide` accepts a mirrored approval, and the waiting call takes that decision; it refuses a mirrored question, which `answerQuestion` answers. Without recipients nothing is posted.

<a id="mcp-task-input"></a>
### MCP task input

A listener on the `'mcp/task-input'` waterfall of `@moonweaveai/orsus-mcp-client` claims a mid-task input request that an unattended activation of an MCP task raises (the MCP client asks in the foreground turn through `ctx.userQuestions` instead and never dispatches it). The request becomes an open `question` item with `mirrored: true`, the request's questions, the trigger `mcp-task-input:<server>:<taskId>:<inputKey>`, and `expiresAt` set to the request's task deadline (the task's TTL or maximum duration). It goes to the same recipients as a Session mirror: the organization's sole owner for an ordinary Session, or the resident's charter humans plus the fallback and organization approvers for a resident, with the resident as author. `answerQuestion` delivers the human's answer to the waiting MCP task, which submits it with `tasks/update` and continues; the Host's bridge is not used. At or after the deadline, `answerQuestion` refuses the answer as expired even if the sweep has yet to run. Expiring the item declines the input with its reason, and a task that ends first expires the item. A request without an asking Session, without recipients, or whose item the inbox refuses is delegated with `next()`; the MCP client then declines it with a logged `MCP_TASK_INPUT_DECLINED` reason. The package needs `@moonweaveai/orsus-mcp-client` only for the event types; nothing loads it.

<a id="further-exploration"></a>
## Further Exploration

- [`resident`](../resident/README.md) provides the residents and charter escalation that route approvals.
- [`duty`](../duty/README.md) admits the work whose actions end up here.
- [`@moonweaveai/orsus-user-approval`](../../interaction/user-approval/README.md) owns the `approval/request` waterfall.

<a id="model-experience"></a>
## Model Experience

None, as the package adds no prompt text, tool declarations, or Session events, and a gated tool call of a resident only waits until a human decides and ends with the existing approval outcome.

#### KV Cache effect

This package contributes no prompt text or tool declarations, so it has no KV cache effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog:

- A continuation does not run the call: the activation must repeat the identical call within `continuationGrantMinutes` after the approval. A call that changes any argument needs its own item.
- A tool call waiting for approval when the Host stops is not resumed. At the next start the inbox expires each open `approval` item that has a `toolCall`, with a `system` audit entry, so it cannot be approved afterwards. The model must issue the call again.
- A later change of charter escalation or of a resident's persona page does not re-address open items by itself. Open decisions are routed again after a Space ownership change and at startup.
- A mirrored question that is still waiting when the Host stops stays open although no wait remains; `answerQuestion` then reports the question closed. An MCP task input item behaves the same: its continuation lives in memory, so the task input is not resumed after a Host restart and the item stays open until its expiry. Retry and re-authentication actions run only through the Host callback that the controller passes to `performAction`.
- The audit stream keeps every record unless `auditRetentionDays` is set, and has no export operation. Each append and each read copies the whole table, and appends share the inbox's serial queue with approval decisions; an environment that floods denied requests slows them. Aggregating or rate-limiting repeated denials is not available. Takeover and capability install records exist only when a producer calls `auditStream.append`; the inbox itself records approvals.
- **The stream covers inbox-routed approvals only.** An approval decided on a foreground Session's own card appears in that Session's `approval/asked` and `approval/decided` log, not in the stream; the stream does hold the egress policy-change record that the approval caused. The takeover (S2-2, S2-9) and capability install (S3-7) producers do not exist yet; each must append `environment-takeover` (`started` and `ended`, with a summary) or `capability-install` records, and its tests must read them back from `auditStream`.
- Interruption scoring and digests for non-approval items belong to a later package, and the inbox views to the client UI.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
