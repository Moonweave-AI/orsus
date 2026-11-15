---
description: "Workforce: the nine-state resident lifecycle, requisitions with owner approval through the human inbox, role templates, assembly, approval guards, and charter and skill trials."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

English | [中文](README.zh.md)

## Summary

`ctx.workforce` governs how a resident is hired, evaluated, improved, put to sleep, offboarded, archived, and rehired. A requisition asks for a new resident and is approved through the human inbox. Every state change follows one closed transition table and writes history. Guards stop a requester from approving its own requisition, a resident from widening authority, and a resident from offboarding its reviewer. `ctx.experiments` alternates two charter patches or skill names across one duty's triggers, keeps the scorecard winner when each version has enough observations, restores the starting charter otherwise, and logs the result.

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

Choose it when residents must enter and leave the organization through approved, auditable steps. Role templates and assembly come with this package; probation, scorecards, and offboarding steps register on this service. The [tool-workforce](../tool-workforce/README.md) package lets a workforce resident draft requisitions and propose offboarding.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-workforce'
  config:
    ownerPrincipal: ada
```

The plugin needs `storageDomain`, `humanInbox`, `org`, and `residents`. It reads `taskMarket` when that service is loaded. `ownerPrincipal` is required.

| Field | Default | Meaning |
|---|---|---|
| `ownerPrincipal` | required | The human who decides standing requisitions and every offboarding and rehire. |
| `dormancyRetentionDays` | 45 | Days a resident stays dormant before offboarding for dormancy is due. |
| `temporaryMaxDays` | 14 | Longest engagement of a temporary resident. |
| `temporaryMaxDailyCostUsd` | 5 | Highest daily cost limit a temporary requisition may request. |
| `probationPassRate` | 0.75 | Lowest pass rate, from 0 to 1, that activates a probationary resident. |
| `maxHiresPerWeek` | 2 | Hires and rehires allowed in any 7 days. |
| `maxHeadcountPerCircle` | 12 | Non-archived residents allowed in one circle. |
| `overloadThreadsPerMember` | 4 | Active threads per member above which a circle counts as loaded for the day. |
| `overloadDays` | 3 | Consecutive loaded days that raise an overload signal. |
| `gapScanMinutes` | 15 | Minutes between capability-gap scans of the task market. |
| `scorecardPeriodDays` | 14 | Days in one scorecard review period. |
| `scorecardCheckMinutes` | 60 | Minutes between checks for a period without scorecards; at most 10080. |
| `scorecardMinMissedMetrics` | 2 | Missed metrics, of seven, that make a scorecard below target. |
| `scorecardImprovementPeriods` | 2 | Below-target review periods an improvement lasts before `failed-improvement` offboarding is due. |
| `scorecardSourceTimeoutSeconds` | 30 | Seconds a metric source may take to read one resident before that resident fails; at most 86400. |
| `scorecardMinFirstPassAcceptance` | 0.6 | Lowest first-pass acceptance rate. |
| `scorecardMaxCostPerAcceptedTaskUsd` | 5 | Highest cost per accepted task, in US dollars. |
| `scorecardMinDeadlineAdherence` | 0.7 | Lowest deadline adherence rate. |
| `scorecardMinUsefulProactiveRate` | 0.6 | Lowest useful-proactive rate. |
| `scorecardMinPeerFeedback` | 0.5 | Lowest positive share of peer feedback. |
| `scorecardMaxSafetyEvents` | 0 | Most safety events in one review period. |
| `scorecardMinWeeklyActivations` | 1 | Fewest activations per week. |
| `experimentDays` | 7 | Days the two versions run before the trial keeps one. A whole number from 1 to 366. |
| `experimentCheckMinutes` | 60 | Minutes between duty-ledger reads and settlement. A whole number from 1 to 10080. |
| `experimentLedgerLimit` | 4096 | Most duty-ledger rows read for one resident in one check. One more row marks the page partial. |
| `experimentMaxAssignments` | 4096 | Most triggers one trial records. A whole number from 2 to 100000. |
| `experimentMinSample` | 2 | Fewest observations each version needs on a metric before it can decide the winner. A whole number from 1 to 1000000. Fewer observations keep the captured charter, and the samples stay on the outcome. |

### States

A requisition moves `requisition` to `rejected` or `assembly`. A resident's record starts at `assembly` and moves `probation`, `active`, and then `improvement`, `dormant`, or `offboarding`; `improvement` and `dormant` return to `active`; `offboarding` ends at `archived`; `archived` returns to `assembly` on rehire. A failed probation moves `probation` to `archived`. Any other move throws `IllegalWorkforceTransition`.

### Role templates and assembly

Add an `assembly` block to register the role assembler and provide `ctx.roleTemplates`. It needs `budget` and `spaceRegistry` besides the services above. Without the block, `assemble` fails until another package registers an assembler.

```yaml
- name: '@moonweaveai/dsh-experimental-workforce'
  config:
    ownerPrincipal: ada
    assembly:
      spaceId: space-people
```

| Field | Default | Meaning |
|---|---|---|
| `assembly.spaceId` | required | Space that receives persona pages. |
| `assembly.parentPageId` | none | Page that holds persona pages; absent, they are created at the top of the Space. |
| `assembly.monthlyDays` | 30 | A resident's monthly budget cap is its daily cap times this many days. |
| `assembly.breakerDailyFraction` | 0.5 | A resident's breaker threshold is its daily cap times this fraction, from 0.01 to 1. |
| `assembly.inboxScanPageSize` | 100 | Inbox items read per page when looking for an earlier provisioning approval item. |
| `assembly.maxStoredTemplateVersions` | 1024 | Maximum total stored template versions, including seeds and history; at least 8. Registration fails when full. |
| `assembly.resumeOnDecision` | true | Resume assembly when the owner decides a provisioning approval item. |

`ctx.roleTemplates` stores versioned role templates: `get(id, version?)`, `forRole(name)`, `list()`, and `register(template)`. Eight seed templates are registered at start. A template names its preset, persona text, skills, default duties, autonomy and budget, and evaluation set. Registering a new version needs a higher `version`; a role name belongs to one template id. See [Writing a role template](../../../docs/cookbook/writing-a-role-template.md).

### Using the service

| Member | Purpose |
|---|---|
| `draftRequisition(by, draft)` / `reviseRequisition(id, by, draft)` | Store a requisition and post a `requisition` inbox item to the owner, and to a human coordinator for a temporary requisition. A revision replaces the content, raises `revision`, and posts a new item. |
| `decide(id, decision, by, note, expectedRevision)` | Settle a pending requisition. The owner decides through the inbox. An agent coordinator may decide a temporary requisition directly. |
| `assemble(id)` | Commit an assembly intent, provision the resident, then open its record in `assembly`. Retry after failure. |
| `startProbation` / `completeProbation(residentId, result)` | Move to `probation`; settle it as `active` at or above `probationPassRate`, otherwise `archived`. |
| `review(residentId, period)` / `startImprovement(residentId, targets)` | Record a review period; a `meets` outcome ends improvement. Start an improvement period. |
| `markDormant` / `wake` | Put an active resident to sleep and wake it. |
| `proposeOffboarding(residentId, reason, by)` / `offboard(id, approval)` / `resumeOffboarding` | Post an approval item; after the owner approves, move to `offboarding`, run the registered offboarding steps, and archive. |
| `proposeRehire(residentId, detail, by)` / `rehire(residentId, approval)` | Post an approval item; after the owner approves, reassemble an archived resident. |
| `record` / `records` / `requisition` / `requisitions` / `proposal` | Read stored state. |
| `signals` / `scanCapabilityGaps` / `recordLoad(circleId, load, at)` | Read and record drafting signals. |
| `onTransition(listener)` / `registerAssembler` / `registerOffboarder` | Observe transitions and register the assembly and offboarding steps that other packages own. |

### Scorecards

`ctx.scorecards` scores every resident in `active` or `improvement` once per review period.

| Member | Purpose |
|---|---|
| `registerSource(metric, source)` | Register the source of one metric. At most one source serves a metric (`ScorecardSourceConflict`). |
| `run()` | Score the latest full period for residents without an applied card. The routine calls it every `scorecardCheckMinutes`; calling it again is safe. Returns what was applied, skipped, and failed. |
| `card(id)` / `cards(residentId)` | Read stored cards, newest period first. |
| `onCard(listener)` | Observe each card after it is applied. |
| `measure(residentId, window)` | Read one resident's seven metrics for a window. The read does not store a card or call `review`. |

The seven metrics are first-pass acceptance rate, cost per accepted task, deadline adherence, useful-proactive rate, peer feedback, safety events, and utilization. Each source returns a `MetricReading` of `value` and `sample` for one resident and window. Rates, peer feedback, and utilization are lower bounds; cost and safety events are upper bounds. Both bounds are inclusive. A `sample` of 0 means no data for a ratio. For safety events and utilization it is a real reading of 0.

### Charter and skill trials

`ctx.experiments` compares two versions of one duty for a resident whose workforce record is `active` or `improvement`. A resident and duty have at most one trial that is not yet `kept`.

| Member | Purpose |
|---|---|
| `start(request)` | Store a trial. `request` is `charter` with two patches or `skill` with two skill names. A patch that changes autonomy, budget, scopes, or escalation needs a human approval on the request. |
| `noteTrigger(trigger)` | Apply the next version for one trigger. `at` overrides the application time. Without it, `appliedAt` is the clock after the charter amendment commits. `occurredAt` records the source-event time. Scorecard windows use `appliedAt`. The same trigger id returns the first assignment and the identity fields stored with it, also after a restart; a stored assignment without them throws. Application before the trial start throws. |
| `run()` | Notice a partial duty-ledger page and settle a trial whose window has ended. The timer calls it every `experimentCheckMinutes`. It does not assign triggers. |
| `supplyApproval(id, approval)` | Store a human approval. When the trial is due or waiting on a protected field, apply the kept version and record the decision. |
| `get(id)` / `list(residentId?)` | Read trials. `list` returns the oldest start first. |

The first trigger runs version A and the second runs version B. Each version is applied over the charter fields captured at the start, so a field only one version changes returns to that captured value when the other version is applied. Settlement keeps the version that wins more metrics among those with at least `experimentMinSample` observations on both versions. The outcome stores each metric's value and sample. A tie, a metric measured on only one version, or too few observations restores the charter fields or the duty procedure captured at the start. The organization decision log then receives one accepted decision. A protected field changes only through `amendCharter` with the approval stored on the trial. A rejected approval leaves the trial `awaiting-approval` until `supplyApproval` provides one the resident registry accepts.

<a id="understand-the-implementation"></a>
## Understand the implementation

`registerOffboarding` journals original Session digests and CAS tokens before handoff, then runs draft export, revocation, budget closure and archival. Install `createOffboardingHostPlugin` over the actual lifecycle, Space, memory, bus and JSONL providers; configure its positive `factPageSize`, circle destinations, resident-to-Space principal resolver and newly approved grant resolver. The adapter includes future commitments, transfers each obligation with an atomic receipt, creates an independently private librarian draft, and revokes pending decisions, charter scopes, Space access and bus subscriptions. Shared provider secrets remain stored. Failures retain admission exclusion and the original journal. The assembler calls `workforceOffboarding.reassemble` after consuming a new rehire approval; only explicitly approved memberships, grants and bus access return.

Requisitions, signals, and daily circle load live in domain `requisition`. Resident records and proposals live in domain `workforce_record`. A transaction never spans the two. A record's `history` holds every transition with its time, actor, and the inbox item that authorized it, and review entries between them.

**Session integrity.** `captureOffboardingGenerations` and `verifyOffboardingGenerations` read every canonical JSONL generation, including compressed files. Changed bytes, added or removed generations, unreadable artifacts, and concurrent writes refuse verification with `OffboardingIntegrityFailed`. The integrating offboarder must exclude writers, resolve every resident Session directory through its persistence provider, and retain the original snapshot durably across retries. The registered offboarder uses these helpers before and after cleanup.

**Approval.** A standing requisition needs the owner. A temporary requisition lasts at most `temporaryMaxDays`, asks for read access only, and sets a daily cost limit within `temporaryMaxDailyCostUsd`; the circle coordinator may also approve it. An approval settles one revision: `decide` carries the revision the decider reviewed, and a revision after that makes the earlier approval `StaleApproval`. A decision already recorded in the inbox by the same person is adopted, so a crash between the inbox write and the requisition write is repaired by repeating `decide`.

**Guards.** The drafter cannot approve its own requisition (`SelfApproval`); a drafter may withdraw it by rejecting. The owner may approve a requisition the owner drafted. An agent cannot request scopes beyond its own charter (`WorkforceAuthorityWidened`). A resident cannot propose offboarding its own reviewer (`ReviewerProtected`); the reviewer comes from the requisition. Offboarding and rehire need an approval whose `requestId` is the proposal's inbox item, recorded in the inbox as approved by the owner, unused (`ApprovalReplayed`), and issued after the resident's last change (`StaleApproval`). `maxHiresPerWeek` and `maxHeadcountPerCircle` refuse the approval and the assembly (`HireLimitReached`).

**Intake.** `scanCapabilityGaps` records one `capability-gap` signal for each task call without bids. `recordLoad` records a circle's active threads per member; the third consecutive UTC day above `overloadThreadsPerMember` raises one `overload` signal. A workforce resident drafts a requisition with `signalId`, which marks the signal `drafted`.

**Assembly and offboarding steps.** The service commits an intent in `workforce_record.assemblies` before provisioning; success replaces it with a resident record. Retry `assemble` after failure or restart; the assembler must return the same resident for the same requisition. Rehire atomically consumes approval, commits `assembly`, and saves a `rehires` entry before calling the assembler. Repeat `rehire` with the same approval after failure. Reassembly must be idempotent and must never restore access while the record is `archived`. Pending rehire blocks probation. `registerOffboarder` adds idempotent steps that run in order; failure leaves `offboarding` until `resumeOffboarding` or `offboard` with the original owner and request succeeds. `rejectProposal(id, by)` lets the owner dismiss a pending proposal by removing it, even when its inbox item is already closed; the resident record stays unchanged.

**Role assembly.** `RoleAssembler` pins the template version in `role_template.assembly_progress` on the first attempt, so a later registration does not change a retry. It then runs these steps in order, and each step looks up its own earlier output before acting: gate on approval, ensure the registry role, create the persona page, provision the resident in `probation` with the template's duties, autonomy, and budget, assign the role seat, and open the budget account (`budget-<residentId>`, daily cap, monthly cap, and breaker in micros). A failure wraps the cause in `AssemblyStepFailed`; the service keeps the intent, so `assemble` resumes at the failed step.

**Provisioning approval.** `ResidentService.provision` needs a human approval. When the owner approved the requisition through the inbox, that decision is the approval. When an agent coordinator approved a temporary requisition, assembly posts one `approval` inbox item to the owner, keyed by requisition id and revision, and stays in `assembly` with `ProvisioningApprovalPending`. With `resumeOnDecision`, deciding the item resumes assembly; otherwise repeat `assemble`. A rejection throws `AssemblyRefused`, which moves the requisition to terminal `rejected`, frees the slot, and stores the reason in `cancellation`. A replayed, stale, or foreign decision throws `ProvisioningApprovalInvalid`. An expired item is replaced by one with a `retry` suffix.

Temporary limits are checked again at approval and before an assembly intent is saved. An expired temporary requisition without an intent moves to terminal `rejected`, releases its headcount reservation, and stores `cancellation` with the time and reason while preserving the original approval. A saved intent remains resumable after expiry or changes in capacity. Requisition items reject default pressure phrases plus the inbox's configured phrases when exposed by its optional `urgencyPhrases` property and include kind, expiry, scopes, tools, budget, and reviewer in `basis.diff`. `role-removed` requires that recorded role to have disappeared; records without a role ID cannot establish removal. `failed-improvement` requires a below-target review after the current improvement transition. Only humans may propose `other`.

Assembly validates charter references and autonomy rules through the resident registry before creating roles or persona pages. A deterministic charter refusal throws `AssemblyRefused`, rejects the requisition, and releases its reservation; resolver failures remain retryable. Seat assignment uses `assignVacant` so it cannot replace an incumbent. The workforce record takes `roleId` from the provisioned resident’s charter. Template registration stores parsed charter fields, discarding unknown nested properties.

`offboard` rechecks the reason before executing persisted proposals. `OffboardingNotDue` leaves the proposal pending and the record unchanged.

Each source read releases its timeout and cancellation listener on success, failure, timeout, or close.

**Scorecards.** Domain `scorecard` holds one card per resident and review period; transactions never span it and the other domains. The routine reads the latest full period of `scorecardPeriodDays` days aligned to the Unix epoch. A resident is scored when it is `active` or `improvement` and was hired before the period ended. A metric is `met` or `missed` against its limit, `no-data` when the source reports `sample` 0 (ratios and cost only), and `no-source` when none is registered; the last two never count as misses. A card is `below` when at least `scorecardMinMissedMetrics` metrics are missed. A resident with no `met` or `missed` metric gets no card and appears in `skipped`. A source that throws, returns an invalid reading, or takes longer than `scorecardSourceTimeoutSeconds` stores no card for that resident, appears in `failed`, and is retried at the next run; other residents are still scored. Each run first finishes cards of earlier periods that were stored but not applied, then scores the latest period. A routine tick is skipped while the previous run is unfinished. Closing the plugin abandons queued runs and the source read in flight, so a source that never answers cannot block unloading. Applying a card records a review period through `ctx.workforce.review`, labelled with the period's UTC dates. When the card and the immediately preceding applied card are both `below` and the resident is `active`, it calls `startImprovement` with one target per missed metric. A `meets` card ends improvement through `review`. Each step repeats safely, so a failure between steps is finished by the next run. A resident still `below` after `scorecardImprovementPeriods` periods in improvement is marked `exhausted`, and only then is `failed-improvement` offboarding due: `proposeOffboarding` needs that many `below` reviews since the current improvement began; the package never proposes offboarding, which stays a human decision through `proposeOffboarding`.

**Charter and skill trials.** Domain `experiment` (version 1, table `trials`) stores one trial per row, apart from `workforce_record` and `scorecard`. The plugin timer calls `run` every `experimentCheckMinutes`. Each version's time in effect is scored with `ctx.scorecards.measure`. Safety events are summed; the other six metrics are averaged by sample. A utilization reading with sample 0 counts as 0, and a rate with no positive sample stays unmeasured. Charter amendments, decision-log writes, and trial updates are separate transactions, so a failure between them is finished by the next `run`. When duties are loaded, the plugin registers `beforeDelivery`, which calls `noteTrigger` before the trigger message is queued. The assignment's trigger id is the event id. `at` is the application time; without it, the clock after the charter amendment commits is used; `occurredAt` is the source-event time and is not used for scorecard windows, which use `appliedAt`. Application before the trial start is rejected and the duty hook drops the event; a source time before the start is assigned at the clock while the trial is running. The returned assignment includes identity fields that the row stores with the assignment. The hook copies them onto the queued message, and `resident:identity` renders that snapshot for the message even after a later assignment amends the live charter. Hooks for one resident and duty still finish one delivery before the next hook starts. `run` only notices a partial ledger page. Closing waits for a charter amendment or decision write that already started, stores the assignment or decision when that write commits, and then releases the experiment domain. A duty-ledger page that is full or contains a malformed admitted trigger marks the trial partial, and settlement restores the charter captured at the start. A metric counts toward the winner only when both versions have at least `experimentMinSample` observations; the outcome stores each value and sample either way.

<a id="further-exploration"></a>
## Further Exploration

- [Workforce subsystem](../../../docs/subsystems/workforce.md) lists the types and the generated Cordis API.
- [Human inbox](../human-inbox/README.md) carries the approval items.
- [Organization](../org/README.md) names the coordinator of a circle.
- [Task market](../task-market/README.md) records the capability gaps this package reads.
- [Writing a role template](../../../docs/cookbook/writing-a-role-template.md) registers a template and checks an assembly.

<a id="model-experience"></a>
## Model Experience

### Workforce service

#### What the model sees

The turn that consumes a duty trigger renders `resident:identity` from the identity stored on that message. A later assignment can amend the live charter before that turn. A turn whose message has no experiment identity renders the live charter. This package adds no tool declaration. The duty-trigger source records the assigned identity in the Session. [tool-workforce](../tool-workforce/README.md) exposes `workforce_draft_requisition`, `workforce_propose_offboarding`, and `workforce_read` to a resident.

#### Token effect

The turn that consumes a duty trigger counts tokens for the assigned version's identity text. A later request follows the live charter. A trial adds no tool declaration.

#### KV Cache effect

The turn that consumes a duty trigger uses the assigned version's identity prefix. A later assignment can change the live charter before that message is consumed, so a following turn can miss the previous prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A temporary resident's `expiresAt` is stored. No timer proposes offboarding when it passes.
- Overload samples come from the caller of `recordLoad`. The package does not measure circle load itself.
- An agent coordinator's approval of a temporary requisition leaves the owner's inbox item open. The item later fails with `RequisitionNotPending`.
- A requisition whose inbox item expired cannot be decided. Revise it to post a new item.
- Rehire keeps the resident's original `kind` and `expiresAt`.
- A failed requisition write after the inbox accepted its item leaves an open inbox item that no requisition refers to.
- Offboarding of a temporary resident also needs the owner's approval.
- Deployment-specific offboarding identities and fresh-grant decisions remain Host inputs.
- The package registers no metric source. The Space, budget, duty, inbox, bus, and watchdog packages register theirs on `ctx.scorecards`; a metric without one is `no-source`, and a resident with no measured metric gets no card.
- The scorecard routine is a timer in this plugin, not a duty owned by a workforce assistant resident.
- Scorecard periods align to the Unix epoch. Changing `scorecardPeriodDays` leaves earlier cards in place, and two cards count as consecutive only when one period ends where the next begins.
- A run scores only the latest full period. Periods that passed while the Host was off get no card.
- An `exhausted` card informs; no code proposes offboarding or tells the owner.
- Probation runs belong to a later package that registers on this service.
- `RoleAssembler.reassemble` throws `ReassemblyUnavailable`; rehire needs an assembler from a later package.
- Seed templates use schedule triggers only, and templates for roles outside the standard evaluation classes choose the nearest class.
- Persona pages are created as `content` pages with the owner as actor.
- The queued duty-trigger message carries the assigned identity. A host that does not load duties assigns only through `noteTrigger` and does not queue that message.
- A duty-ledger page that is full or contains a malformed admitted trigger stops further assignment. The trial restores the charter captured at the start and still records an accepted decision.
- A crash after the decision log opens a record and before the trial stores its id can leave an extra open decision. The next `run` opens another record and accepts it.
- Skill versions are names on the duty procedure. This package does not register a skill.
- A tie, a one-sided metric, or fewer than `experimentMinSample` observations on both versions restores the charter captured at the start. The outcome still stores the values and samples.
- Protected charter fields change only through `amendCharter` and the human approval stored on the trial.
- `ctx.scorecards.measure` reads one window for a trial and does not store a card or call `review`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Trial rows use a new domain named `experiment` so writes do not bump the in-flight `workforce_record` and `scorecard` schemas. That name is not in the settled identifier list. `ExperimentId` is the trial's branded id. Charter amendments, decision-log writes, and trial updates are not one transaction; `run` retries the step that did not finish.

</details>
