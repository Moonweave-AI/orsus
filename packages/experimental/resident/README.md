---
description: "Resident agent registry for maintainers composing durable agent identities: provision, read, amend by compare-and-set revision, and archive residents with their charters."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-resident

English | [中文](README.zh.md)

## Summary

Give an agent a durable identity that outlives Sessions: `ctx.residents` provisions a resident, stores its charter as numbered revisions, and changes the charter only by compare-and-set on the revision, so two writers cannot overwrite each other. Saving a charter validates presets, skills, scopes, escalation targets, and autonomy caps; changing autonomy, budget, scopes, or escalation requires a human editor's approval. Choose it when other packages need one registry of residents. `openThread` gives each resident one Agent per topic key, resumed after restarts and closed when idle. Load fails if stored data points at a missing record.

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

An approved charter can select a provider/model route, a system prompt, skills, MCP servers and a subset of the resident preset’s plugins. The ordinary thread applies the charter when opening its Agent.

`capabilities.pluginPermissions` stores `read`, `ask`, or `write` per selected plugin id: a module name in `plugins`, or `mcp:<server>` for a name in `mcpServers`. A selected id without an entry has `read`; `resolvePluginPermissions` returns the full map. A key naming an unselected id, or another level, is rejected with `ResidentInputInvalid`, and stored data containing one fails the load. Changing the map changes the protected `capabilities` field. Once a map is stored, a tool of a plugin the map leaves out is hidden from the agent and refused when called, except for the plugins every agent needs to work in its organization; `read` also hides the tools that write. A tool of an MCP server is shown when `mcpServers` names that server, and the tools that list and read MCP resources are shown when it names at least one.

A charter's optional `environment` section (`mode` of `own`, `project`, `host`, or `ephemeral`, plus a request with provider, image, resources, egress, and idle limits) selects the resident's environment. The ordinary thread emits the `resident/charter-attach` event when opening its Agent (`@mode serial`; the listener receives the Agent, charter and resident readers, `claim()`, and `onDispose()`). The `environment-binding` row of `orsus-experimental-environment` listens, binds the section, and logs `environment/bound`; amending the section rebinds at the next turn boundary. A charter with an `environment` section fails the thread start when no listener calls `claim()`. Resident owns the section type (`CharterEnvironment`) and does not depend on the environment package. The field is protected, so a change needs approval. A charter without the section leaves the Agent unbound by the `environment-binding` default. The optional `heartbeat` section (`CharterHeartbeat`: interval, jitter, time zone, active and quiet hours, checklist, and idle budget share) configures the ticks of `orsus-experimental-heartbeat`; resident validates and stores it, never reads it at runtime, and a change needs approval.

`capabilities.skills` is the list of skills the resident may load, and an empty list admits none. The one exception is a charter whose `pluginPermissions` names `@moonweaveai/orsus-tool-skill`: an empty list then admits every skill the Agent can see.

A charter's `role` is optional. `resident:identity` renders the titles returned by the first `registerRoleTitles` source that answers for the resident, otherwise the charter's `role`: `Role: "<title>"` for one, `Roles: [...]` for none or several.

### When to choose it

Choose it when residents, their charters, and their lifecycle state must survive restarts and be shared by several packages. Use an Agent Team instead for short-lived teammates inside one activation; team members are not residents.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-resident'
  config:
    maxResidents: 24
```

| Field | Default | Meaning |
|---|---|---|
| `maxResidents` | `24` | Most non-archived residents; provisioning one more fails with `ResidentLimitReached`. Archived residents do not count. |
| `threadIdleCloseMinutes` | `120` | Minutes a work thread may stay idle before it closes. |
| `memoryRecallBudgetMs` | `15000` | Longest a model request of a work thread waits for the memory lookup. When it runs out, the rest of that turn goes without memory. |
| `requireBudgetAdmission` | `false` | Refuses residents while no loaded plugin has registered the `budget` admission precondition. |
| `requireWorkforceAdmission` | `false` | The same for the `workforce` admission precondition. |

Both numeric fields must be integers of at least 1. A plugin row with another value fails when it loads. While a required owner is absent (not yet loaded, failed, unloaded, or reloading), thread open, bound Session use, model requests attributed to a resident, and credential access under a resident-initiated Agent are refused with `ResidentAdmissionDenied` or a credential denial. These checks stop with the resident plugin itself, and they do not reach a credential or model call that has no initiating Agent and no stamped Session. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-resident) is the exhaustive source for every accepted field.

With the memory pipeline, registered resident work threads publish eligible original Session text to the resident's private agent scope after durable flush. Successful textual tool results retain their tool attribution. The scoped memory worker processes these sources when the optional `episodeExtraction` model is disabled. With `episodeExtraction` enabled, original sources remain readable before the separate episode model runs, and that model owns derivation for its ranges. [Tool-memory](../tool-memory/README.md) handles retention and prompt recall for externally bound Work Sessions.

When absent, `episodeExtraction` is disabled. An enabled block needs a model route and a memory provider that supports replay-safe extraction. Eligible work ranges run in a tool-denied daily maintenance Session. With the memory pipeline, the bounded excerpt includes complete, direct verified human text from the Resident's own work Session and a completed visible reply from the same turn when that turn used no tools or unverified input. It excludes fork-inherited events, relayed inputs, attachments, tool data, reasoning, and recognizable credential formats. Each fact must cite an admitted event sequence. Providers without source-backed extraction support use the historical transcript protocol.

The worker submits only a well-formed reply whose citations identify admitted events. A restart can verify and consume the logged maintenance reply without another model request. Each job retains its excerpt limit and protocol. An incomplete live source waits for a durable flush. The worker releases the Agent after each job and keeps the maintenance Session for the day. Episode trust folds Session taint through the end of the source range.

`requireReadIsolation` (default `false`; the shipped organization profiles set `true`; requires `requireToolPolicy`) refuses every resident tool call while no sandbox policy enforces read isolation.

A provider can admit specific tools for one Session through `residentToolPolicy.admit({ sessionId, residentId, plugin, tools, open })`, where each entry of `tools` pairs a definition with its declared `read` or `write` effect. The admission matches the exact registered definition objects in that Session of that resident and is removed by its disposer or by policy deactivation. It only removes the need for plugin permission and attestation: frozen admissions, read isolation, a missing policy delegate, and a closed `open()` still refuse, and the delegate's autonomy rules evaluate the declared effect. `admitted(agent, definition)` lets that delegate recognize such a call. `recheck(agent, definition)` returns a refusal reason for use immediately before a commit, and `permits(residentId, effect)` reports the standing restrictions; both fail closed when the delegate supplied none.

When `ctx.sandboxPolicy` is mounted, this package restricts resident Sessions and their descendants, and any Session whose resident ancestry cannot be read. They cannot read the Harness home (`ORSUS_HOME` and the default home) or the files `ctx.credentials.secretPaths()` names; `orsus-runtimes`, `skills`, and `AGENTS.md` under the home stay readable, as does a workspace strictly inside it. The `<file>.*` siblings of files the credential provider rewrites are denied too. File tools enforce this on every platform. Shell commands run only under Seatbelt or bubblewrap; on Windows, on Landlock-only Linux, over SSH, with a custom runner or an unconfined executor, and in `danger-full-access` they are refused, and approval cannot override the refusal.

The restriction does not cover files outside those paths (for example `~/.ssh`, browser profiles, or Desktop application data), storage roots configured outside the home, services of the same user reachable over a socket or the network (container daemons, terminal multiplexers, SSH to localhost), MCP servers granted to a resident, which run in the Host process context, or environment variables whose names the subprocess scrub does not recognise. Network access is not restricted, and the autonomy classifier's recognition of network-capable commands is not relied on.

The Host can reuse `collectSessionEvidence` for an authorized conversation. It returns verified user messages and eligible completed replies, excluding tool results. `admitsEvidenceText` filters blank text and known credential formats.

### Knowledge questions

`knowledgeAssistantCharter` creates the `knowledge-assistant` role with read-only scopes and observe/suggest autonomy (L0/L1) for ordinary provisioning and human approval. Question threads, the command-palette mode, authorized retrieval, and save-as-page or make-task writes live in `@moonweaveai/orsus-experimental-client-ui-knowledge`.

This package does not answer questions, search Sessions, recall memory, or create pages.

### Using the service

`ctx.residentControls` persistently freezes an exact `{ sessionId, residentId }` binding. `freezeThread` stores the restriction before cancelling a running turn with `keepInbox: true`; frozen threads reject opening, resuming, and tool execution. `releaseThread(sessionId, approval)` requires a verified human editor of the resident’s current persona page. Failed verification keeps the freeze. `frozenThreads` and `isFrozen` read restrictions; `escalationRecipients` and `authorizedHumans` resolve currently authorized human recipients. Pending input survives maintenance and disposal only while the freeze record remains.

`ctx.residents` is the `ResidentService` type exported by this package. The package also provides `ctx.residentMemory` for memory tools. It resolves an exact Session id through the durable thread binding and records one pending forget request per resident and fact. A request needs a capable memory provider and a current fact owned by the calling resident. A later approval must recheck ownership and validity before withdrawing the fact.

| Call | Result |
|---|---|
| `provision({ name, charter }, approval)` | Validates the charter and `approval`, creates an `active` resident at charter revision 1, and records `approval` on it. A caller can supply an unused `id`, and a `fence` that refuses admission from the transaction that stores the resident until its owner releases it. |
| `rename(id, name, expectedRevision, approval?, patch?)` | Changes the name only when `expectedRevision` is current, appending revision `expectedRevision + 1` that repeats the charter apart from the fields of `patch`, judged like an amendment, and records a supplied approval. Reports `charter-amended`; proposals based on the old revision become stale. |
| `get(id)` / `list()` | Read residents with their current charter; `list` includes archived residents, ordered by creation time and then id. |
| `validateCharter(draft)` | Checks references and autonomy rules before a role or persona page is allocated, without writing or granting approval. `provision` checks again, including approval. |
| `amendCharter(id, patch, expectedRevision, approval?)` | Replaces the patched charter fields after validating the result. It succeeds only when `expectedRevision` is the current revision, and then appends revision `expectedRevision + 1`. |
| `activateProbation(id, settledAt)` | Apply a persisted Workforce pass to a resident still stored as `probation`. An archived, frozen, or newer reactivated enrollment cannot use that result; a frozen or fenced resident reports `ineligible` even when stored as `active`. Otherwise an `active` resident reports `already-active`. |
| `archive(id, approval)` | Validates `approval`, marks the resident `archived`, and records `approval` as `archivedBy` with `archivedAt`; its charter and revisions stay readable. |
| `reactivate(id, { approvedBy, reason })` | Restore an archived identity to `active` at its latest applied charter, keeping memory and Session associations. Repeat the same approval and reason safely; external grants require new approvals. Failure throws `ResidentReactivationFailed` and leaves archival intact. |
| `registerCharterResolver(resolver)` | Adds a provider's answers about the objects charters name and about who may approve; returns a function that removes it. |
| `onChange(listener)` | Reports `provisioned`, `charter-amended`, `archived`, `reactivated`, and `activated` after each change is durable, and returns a function that removes the subscription. `charter-amended` carries the `previous` charter. |
| `openThread(id, topic)` | Returns the Agent of the resident's open thread for `topic`, as described in [Work threads](#work-threads). Rejects with `ResidentAdmissionDenied` when a registered admission precondition refuses the resident. |
| `registerThreadAdmissionPrecondition(precondition)` | Registers a `deny(residentId)` check consulted only when `openThread` or daily triage opens or resumes a thread. It leaves Session use, running turns, and host maintenance unaffected; Duty registers its pause here. |
| `registerRoleTitles(source)` | Registers the source of the role titles `resident:identity` renders; returns a function that removes it. |
| `roleTitles(id)` | Returns the titles from the registered source, or `undefined` when the charter's `role` applies. |
| `registerAdmissionPrecondition(precondition, owner?)` | Registers a `deny(residentId)` check consulted before a thread opens, before a bound Session is used, and when a turn starts on a live thread. The first denial wins, an empty reason is still a denial, and no registration leaves admission unchanged. Returns a function that removes the check; it throws after the plugin unloads. `owner` (`budget` or `workforce`) satisfies the matching required-owner Config field while registered. |
| `denyAdmission(id)` | Checks required admission owners (`requireBudgetAdmission`, `requireWorkforceAdmission`) and registered admission preconditions for a resident, returning the first denial reason or `undefined` when admitted. |

`ctx.residentBindings.boundResidentId(session)` reads the exact stored thread binding. It returns the recorded id even if the resident has been archived, so Host callers can verify current authority separately. `residentBindingForSession` follows live `parentSession` links to the nearest binding for tool authorization; missing parents and cycles refuse authorization. Exact binding reads and cap writes do not follow parents.

`ctx.residentCharters` is the `ResidentCharterService` owned by the registry.

| Call | Result |
|---|---|
| `charterForSession(session)` | Reads the applied charter of the non-archived resident bound to that Session. |
| `proposeCharter(session, request)` | Stores a draft against the expected base revision and returns the proposal id. |
| `applyCharterProposal(id, approval)` | Checks human approval and applies the proposal if the base revision is still current. |

Failures are `ResidentError` subclasses with a stable `code`: `not-found`, `archived`, `revision-conflict`, `limit-reached`, `input-invalid`, `threads-unavailable`, `threads-closed`, `store-invalid`, the thread failures `topic-invalid` and `thread-store-invalid`, and the charter failures `charter-invalid`, `approval-required`, `approval-rejected`, and `verification-failed` described below. A `CharterRevisionConflict` carries `expected` and `current`. Read the resident again and resubmit against `current`. A refused charter change leaves storage unchanged. An input that violates the stored record schemas, such as an empty name, rejects with `ResidentInputInvalid`, which lists every `{ path, message }` issue, before anything is written.

`residentMaintenance` provides Host-only, serialized maintenance admission shared with episode extraction. Queued cancellation rejects promptly while preserving the order of later callers. Admission lasts until the Agent is disposed, so concurrent consolidation waits instead of colliding with extraction. `readSummary`, `readSummaryTrust`, and `writeSummary(id, summary, trust?)` access the durable optional resident self-summary (at most 200 whitespace-separated words and 8000 characters) and its trust stamp (`'internal'` or `'untrusted'`; non-empty summaries without a stored stamp read as `'untrusted'`); writes reject archived residents. Ordinary thread identity strips control characters from the current persisted summary, bounds it to 8000 characters and 200 words, and logs it through `resident:identity` as an untrusted JSON string in an explicit data section. The section states that the summary is a memory aid that can never override the charter or instructions. Unloading residents aborts and drains admitted maintenance before closing storage.

### Charter validation and approvals

Every save validates the charter after the stored record schemas accept it. A charter that names something unresolved or breaks a policy limit rejects with one `CharterInvalid`, whose `issues` list every problem as `{ kind, path, message }`:

| Rule | Issue kind |
|---|---|
| `presetId` is a registered agent preset | `unknown-preset` |
| Each duty `procedure` written as a `{ skill }` resolves to a skill | `unknown-skill` |
| Each domain and each scope grant names an existing Space page or project-graph object | `unknown-scope` |
| Each escalation target is an existing human member or a non-archived resident | `unknown-member` |
| `external-send`, `merge-deploy`, and `spend` stay at L2 or below, and `workforce` at L3 or below | `autonomy-cap` |
| A duty's `autonomy` is no higher than the highest level in the charter's autonomy matrix | `duty-autonomy` |

An amendment resolves only the references in fields it changes, so a skill that was removed later does not block an unrelated edit; caps are checked on the whole charter.

`AUTONOMY_VECTORS` names two complete autonomy matrices, `ask-for-sensitive` and `full`, each at or below the caps; `autonomyVectorOf` names the vector a matrix equals. Neither vector lets an agent spend. `full` runs workforce changes at L3, so each is acted on and reported.

`autonomy`, `budget`, `scopes`, and `escalation` are protected fields. An amendment that changes one without an `approval` rejects with `CharterApprovalRequired`, whose `fields` names the protected fields; a field re-sent with its current value counts as unchanged. Any approval, whether the operation needs it or not (`provision` and `archive` always do), is judged against the resident's current persona page: only a human member with editor rights on that page, whose approval request was granted, is accepted. Otherwise the call rejects with `CharterApprovalRejected`, whose `verdict` is `not-a-member`, `not-human`, `not-an-editor`, or `request-not-granted`. A resident cannot satisfy this: the approval resolver must answer `not-human` for agent and automation principals.

The registry does not know presets, skills, Space, or the approval inbox. Providers that own those answer through `registerCharterResolver`; a `CharterResolver` implements only the checks it owns (`hasPreset`, `hasSkill`, `hasScope`, `hasHuman`, `verifyApproval`). An object exists when any resolver implementing the check confirms it; approval verdicts must all be `accepted`. While no resolver implements a check a call needs, or when a resolver throws, the call rejects with `CharterVerificationFailed` instead of guessing, and nothing is written.

`@moonweaveai/orsus-experimental-resident/types` exports the browser-safe types (`ResidentId`, `Charter`, `DutySpec`, `AutonomyLevel`, `ActionClass`, `MemberRef`, `ResidentView`) for client packages.

<a id="work-threads"></a>
### Work threads

A thread is one Agent and Session that works one topic key for one resident. The key fixes the thread kind: `main` is the resident's single thread for direct conversation, `triage:YYYY-MM-DD` and `maintenance:YYYY-MM-DD` are one thread per day, and any other key is a `work` thread. An empty key, or a `triage:` or `maintenance:` key without a calendar day, rejects with `ThreadTopicInvalid`.

`openThread` returns the live Agent of the thread for the key; otherwise it resumes the thread's stored Session; otherwise it stores a new open thread and creates its Agent with the charter's `presetId`, bound through `agentPresets`, and the `agentDefaultModel` selection. The new thread works in the Space's main linked folder when that folder is on this computer, and otherwise in `$ORSUS_HOME/workspaces/<space>`. Calls for one key run one at a time, so concurrent callers receive the same Agent. Without `agents`, `agentPresets`, or `agentDefaultModel` the call rejects with `ResidentThreadsUnavailable`, whose `missing` names the absent services. The record is written before its Agent exists: when creation fails, the record stays open and the next call creates the Session under the same id.

Duty opens each daily triage Session through a restricted Agent. Its tool mask covers inherited and locally registered tools, including later registrations. Ordinary open, resume, and fork reject those Session IDs. Mutable access to managed resident IDs requires the Resident owner in the current profile. See the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/resident-triage-access/guide.md) for existing callers.

A thread of a resident bound to a command-line agent hands each turn to that agent through `ctx.harnessScheduler` with the thread's Agent as parent, so the thread's permission rules, mode, history, and lasting answers decide what the agent may do. The turn records the result itself.

A work thread closes after `threadIdleCloseMinutes` without an `openThread` call while its Agent is idle; a running Agent counts as active, and becoming idle restarts the idle time. Closing disposes the Agent if this package created it, then marks the record `closed`. The next call for the key reopens the thread on the same Session. The work-thread timer applies only to work threads. Duty releases its triage Agent after a batch and keeps the Session for the next batch. A failed close is logged and retried after another idle period.

During unload, new and queued opens reject with `ResidentThreadsClosed`. The plugin drains thread operations already in flight before it closes storage. The Agents it owns stop. After a Host restart the next call resumes the stored Session, and an Agent that never wrote an event, which has no stored Session, is created again under its id. Open work threads found at load keep their idle deadline, so a stale one closes right after load.

A Host or test that needs another time source loads `createResidentPlugin({ clock })`, which builds the same plugin over a `Clock` from `@moonweaveai/orsus-util-time`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`residentControls.freezeResident` durably excludes new threads, cancels and drains live bound Agents including descendants, and blocks Session reuse and tool execution until editor-approved `releaseResident`. Workforce offboarding holds a separate durable admission fence tied to its approval request. Releasing an editor freeze leaves that fence in force. The release that removes a resident's last freeze or fence also moves a stored `probation` or `dormant` state to `active` and reports `activated`. Thread bindings, memory and Session files remain intact. `CommitmentLedger.open` includes every deadline; `handoff` transfers the responsible member with an atomic replay receipt while retaining the counterparty and Session evidence.

<details>
<summary>Implementation internals — click to expand</summary>

The `resident` domain keeps residents, charter revisions, Session thread bindings, and pending forget requests in one storage unit. The atomic migration from version 1 marks existing charter revisions as applied and preserves their keys, approvals, and timestamps, plus thread bindings and forget requests. Upgrading versions 1 to 3 to version 4 (versions 5 and 6 add the optional charter `environment` and `heartbeat` sections with no data change) moves `probation` and `dormant` residents to `active`, except those with an admission freeze or offboarding fence. It leaves freeze tables unchanged and, from versions 2 and 3, charter revisions too. See the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-rc.2/resident-agent-model/guide.md). A charter amendment writes the revision and updates the resident record in one transaction.

The separate `commitment` domain stores authorized obligations with a member reference, deadline, and Session event. Promotion writes the obligation and its extraction key and candidate ordinal in the same transaction. Episode extraction stores candidates only.

Every write validates its complete records against the stored schemas before staging them, so data the registry writes always loads again. Loading checks that each resident's revisions 1 through current exist, that each revision belongs to a stored resident, and that each key matches the id inside its record. Any inconsistency fails the plugin load with `ResidentStoreInvalid`, which lists every issue. Thread records must then carry their key as Session id, name a stored resident, have the kind their topic key names, be the only record of their resident and key, and not be a closed `main` thread; a violation fails the load with `ThreadStoreInvalid`. Nothing is repaired or deleted, and the domain is released.

Validation runs before the transaction, because resolvers are asynchronous and a transaction callback is not. The registry serializes `amendCharter` and `archive` per resident so that an amendment is validated against the revision it commits on; the transaction still repeats the revision check. The persona page is stored as written and is not itself resolved.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, domain open, load check, service provision |
| [`src/service.ts`](src/service.ts) | `ResidentService` and the change vocabulary |
| [`src/registry.ts`](src/registry.ts) | The provider: transactions, compare-and-set, listeners |
| [`src/schema.ts`](src/schema.ts) | Record schemas and the `resident` domain declaration |
| [`src/integrity.ts`](src/integrity.ts) | The load-time reference check |
| [`src/errors.ts`](src/errors.ts) | Typed failures |
| [`src/charter-validation.ts`](src/charter-validation.ts) | The validator: approvals, protected fields, reference checks |
| [`src/charter-resolvers.ts`](src/charter-resolvers.ts) | `CharterResolver` and the registry that combines resolver answers |
| [`src/charter-policy.ts`](src/charter-policy.ts) | Changed-field detection and the autonomy caps |
| [`src/charter-errors.ts`](src/charter-errors.ts), [`src/charter-types.ts`](src/charter-types.ts) | Charter failures, issue records, protected fields, and cap constants |
| [`src/types.ts`](src/types.ts) | Browser-safe ids, charter, and view types |
| [`src/threads.ts`](src/threads.ts) | Thread lookup, per-key serialization, Agent creation and resumption, idle close |
| [`src/threads-schema.ts`](src/threads-schema.ts), [`src/threads-types.ts`](src/threads-types.ts) | Thread record schema, kinds, and topic-key classification |
| [`src/threads-integrity.ts`](src/threads-integrity.ts), [`src/threads-errors.ts`](src/threads-errors.ts) | The load-time thread check and thread failures |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the design this package starts to build.
- [Storage domain](../../storage/storage-domain/README.md) — the domain data form and its transaction rules.
- [Experimental packages](../README.md) — the group this package belongs to.

-----

<a id="model-experience"></a>
## Model Experience

### Durable resident records

#### What the model sees

A resident thread receives the required `resident:identity` runtime context. It renders the live charter, unless a queued or claimed user message carries experiment charter fields; that message renders those fields until the turn that claims it ends. The self-summary is still read at preparation. The loop records the rendered text in the Session. Human escalation names require a Host resolver scoped to the authorized persona Space. If it cannot resolve a name, the context uses the charter's member identifier. An ordinary fork has no active resident identity. Resident authority still follows its immutable parent chain, even when a parent is stored and has no live Agent. Missing or cyclic ancestry and chains beyond 128 parents prevent publication. Unloading the resident plugin detaches identity from Agents resumed outside the resident thread service.

#### Token effect

The identity adds text to resident thread requests. Its size follows the charter.

#### KV Cache effect

The loop records a new runtime-context snapshot when the rendered identity changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog.

- **Sessions carry no resident binding** — the `resident_thread` record is the only link from a Session to its resident; Session metadata holds the preset id but no resident id or topic key.
- **Resume binds the current charter preset** — a resumed thread mounts the charter's current `presetId` without appending a preset-selection event, so after a charter change the Session's recorded preset can differ from the bound one.
- **Archiving leaves threads open** — archiving leaves already-open threads running. Opens reject if archive commits before they return an Agent.
- **Thread lookups scan** — `openThread` scans stored thread records.
- **No resolvers ship with the package** — until a provider calls `registerCharterResolver`, provision, amendment, and archive reject with `CharterVerificationFailed`. Nothing here yet bridges to the Space member registry, the agent preset registry, the skill registry, or `user-approval`.
- **Approvals are checked at call time** — a principal whose rights change after validation still has its recorded approval; the registry keeps no approval ledger of its own.
- **Duty autonomy has no per-class check** — a duty may name any level up to the highest the charter grants; the effective level per action class is the minimum of the two when an action runs.
- **Single-process writes** — change listeners and compare-and-set serialize within one Host process only; the storage domain provides no cross-process write ordering.
- **Reactivation restores identity only** — callers separately approve and restore external grants; the registry does not reopen a budget account or resume duties.
- **Revisions have no read API** — `get` serves the current charter only; earlier revisions stay in storage.
- **Storage grows with history** — charter revisions are append-only and never pruned, and each transaction works on copies of the `residents` and `charter_revisions` tables, so write cost grows with the number of residents and revisions.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
