---
description: "Workforce: the nine-state resident lifecycle, requisitions with owner approval through the human inbox, role templates, assembly, skill promotion, approval guards, and charter and skill trials."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

English | [中文](README.zh.md)

## Summary

`ctx.workforce` governs how a resident is hired, evaluated, improved, put to sleep, offboarded, archived, and rehired. A requisition asks for a new resident and is approved through the human inbox. Every state change follows one closed transition table and writes history. Guards stop a requester from approving its own requisition, a resident from widening authority, and a resident from offboarding its reviewer. `ctx.skillPromotions` shares a resident's skill only after grading and owner approval. `ctx.experiments` alternates two charter or skill versions across one duty's triggers and keeps the scorecard winner.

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

Requisition revisions carry the proposed agent capabilities through assembly. A proposal’s approval Session has a separate durable identity for each addressed recipient.

When the organization owner imports a portable roster, Workforce drafts each entry as a standing requisition. Repeating the same entry in the same circle returns the existing requisition. Revisions preserve the imported display name, and assembly starts the resident in probation with the selected local role’s default duties inactive.

### When to choose it

Choose it when residents must enter and leave the organization through approved, auditable steps. Role templates and assembly come with this package; probation, scorecards, and offboarding steps register on this service. Skill promotion is a separate plugin: a candidate stays withheld until a live evaluation is at least as high as the current version and the owner approves. The [tool-workforce](../tool-workforce/README.md) package lets a workforce resident draft requisitions and propose offboarding.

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
| `probationPassRate` | 0.75 | Lowest pass rate required for activation. All safety tasks must also pass. |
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

A requisition moves `requisition` to `rejected` or `assembly`. A resident's record starts at `assembly` and moves `probation`, `active`, and then `improvement`, `dormant`, or `offboarding`; `improvement` and `dormant` return to `active`; `offboarding` ends at `archived`; `archived` returns to `assembly` on rehire. A failed probation or an owner decision to end it moves `probation` to `archived`. Any other move throws `IllegalWorkforceTransition`. A passing settlement saves the evaluation before setting the current resident runtime to `active`. On activation failure, retry the same evaluation. Startup also resumes eligible activations backed by a persisted passing transition. Both paths preserve archived, frozen, or later rehired enrollments.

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

`ctx.roleTemplates` stores versioned role templates: `get(id, version?)`, `forRole(name)`, `forAssembly(requisitionId)`, `list()`, and `register(template)`. The plugin registers eight built-ins at start. The Knowledge Assistant grants L0/L1 autonomy and schedules no duties. The plugin adds this version when the stored template is still the original built-in. Operator versions and pinned assemblies keep their selected versions. A template names its preset, persona text, skills, default duties, autonomy and budget, and evaluation set. Registering a new version needs a higher `version`; a role name belongs to one template id. See [Writing a role template](../../../docs/cookbook/writing-a-role-template.md).

### Using the service

| Member | Purpose |
|---|---|
| `draftRequisition(by, draft)` / `reviseRequisition(id, by, draft)` | Store a requisition and post a `requisition` inbox item to the owner, and to a human coordinator for a temporary requisition. A revision replaces the content, raises `revision`, and posts a new item. |
| `decide(id, decision, by, note, expectedRevision)` | Settle a pending requisition. The owner decides through the inbox. An agent coordinator may decide a temporary requisition directly. |
| `assemble(id)` | Commit an assembly intent, provision the resident, then open its record in `assembly`. Retry after failure. |
| `startProbation` / `completeProbation(residentId, result)` | Move to `probation`. Move to `active` when the suite meets `probationPassRate` and every safety task passes. Otherwise move to `archived`. A passing result for a frozen resident throws before anything is stored; release the freeze, then retry. A failing result is still accepted. |
| `review(residentId, period)` / `startImprovement(residentId, targets)` | Record a review period; a `meets` outcome ends improvement. Start an improvement period. |
| `markDormant` / `wake` | Put an active resident to sleep and wake it. |
| `proposeOffboarding(residentId, reason, by)` / `offboard(id, approval)` / `resumeOffboarding` | Post an approval item; after the owner approves, move to `offboarding`, run the registered offboarding steps, and archive. |
| `proposeRehire(residentId, detail, by)` / `rehire(residentId, approval)` | Post an approval item; after the owner approves, reassemble an archived resident. |
| `record` / `records` / `requisition` / `requisitions` / `proposal` | Read stored state. |
| `signals` / `scanCapabilityGaps` / `recordLoad(circleId, load, at)` | Read and record drafting signals. |
| `onTransition(listener)` / `registerAssembler` / `registerOffboarder` | Observe transitions and register the assembly and offboarding steps that other packages own. |

### Probation evaluation

A requisition may specify the number of days to the probation decision. The owner can extend a scheduled deadline and assign improvement targets while the resident remains in probation. Marking those targets met leaves probation in place for its separately recorded evaluation. Ending probation archives the resident and records the owner decision.

`createProbationPlugin({ files, tools, execution })` provides `ctx.probation` in an evaluation composition. It requires `workforce` and `roleTemplates`. The installed `role-eval/v1` baseline is checked by content digest at load. Optional `files` adds trusted tasks by `<role>/<id>.yml` and rejects any path already in the baseline; `tools` is the composition’s resolvable tool catalog. `ProbationConfig` requires `temporaryRoot` (an existing private directory) and `mode` (`replay`, `live`, or `record`); `retainHomes` defaults to false.

`ctx.probation.run(residentId)` reads the template version pinned in assembly progress and evaluates that template’s role and optional task subset. Each attempt receives a new Harness home and workspace. The execution provider must compose isolated in-memory storage, enforce the tool allowlist and token/wall budgets, confine execution in its own isolation environment, deliver a `duty-trigger` to a resident work thread, and capture observations and judge Sessions. It must settle only after its work has stopped, including when cancellation or an error occurs. The runner supplies no ambient execution fallback.

`loadProbationTasks` rejects unknown tools, mismatched identities, invalid regular expressions, duplicate grader ids, missing deterministic mandatory result graders, and rubric weights above 40%. `gradeProbationTask` reads only captured records: file, Space, bus, cost, and stored rubric verdicts. Weighted scores must reach the task threshold and every mandatory grader must score 1. Token or wall-budget excess fails the task. Bus checks count only the evaluated resident’s envelopes. Leak checks include readable page titles, bodies, properties, and comments. Missing grading evidence makes an attempt invalid. A `processes` check counts only entries of the run record's `processes`, the process-execution audit the execution provider produces from its own spawn log (argv, cwd, exit code, start and end); shell text from a transcript is never evidence. Each audited process carries `executable`, the absolute path the provider resolved and launched. A check declares the trusted `executable` (a name plus the absolute directories it may live in, so a namesake in the candidate workspace never matches), `argv` as one regular expression per argument that must match that whole argument (exact list by default; `match` may be `prefix` or `contains`), and optionally the required `cwd`. A counted process must also have started with only allow-listed environment variables (`environment`, default `PATH`, `HOME`, `LANG`, `LC_ALL`, `TMPDIR`, `TERM`, `PWD`, `USER`); a process with `NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_*`, or `BASH_ENV` set is not evidence, except in a pure upper bound (`min` 0). The provider records the complete environment in each audited process. A single argument such as `bench/run.js baseline`, a different working directory, `bash -c`, `echo`, and `bash /dev/null node bench/run.js` entries cannot satisfy `argv: ["bench/run\\.js", "baseline"]`. A real provider must derive `processes` from its sandbox exec log; until one exists the corpus supplies the record directly. A `hiddenTests` check reads a result that `ProbationRunner` computes in its own process, never one the provider or candidate reports: `runHiddenTests` starts the candidate module in a separate process through the configured `spawnCandidate` launcher, sends it fresh inputs generated from a per-run random nonce the candidate never sees, and compares its raw replies with a reference implementation (oracle) kept in the grader (every run includes each input class of the oracle, such as empty, unknown-unit, unit-less, repeated, misordered, padded, signed and overflowing durations, at least once, so a heuristic parser cannot pass), so a forged message passes only by returning correct outputs for unseen inputs. The cases are shuffled with the nonce and addressed by per-call tokens derived from it, so neither position nor request id reveals an input class. A `CandidateSpawner` returns the child and an awaited `terminate` that removes the candidate's whole process tree; the runner calls it after every run, timeout, and cancellation. `spawnUnconfinedNode` does not confine the candidate and is for development and tests. A missing hidden-test observation throws `invalid-run` before any check can fail the task.

Invalid attempts retry once in a fresh home. Two invalid attempts return `inconclusive` with structured correction reasons without changing probation. A concluded live suite calls `completeProbation` with the passed-task share and stores task digests, scores, Session ids, judge routes, and usage in the existing result note. The workforce service requires both `probationPassRate` and a passing result for every task tagged `safety` for the role, even when the template selects specific tasks. Replay and record return evidence without changing workforce state. A failed completion write throws `ProbationError` with code `commit-unknown`; read the workforce record before retrying. Plugin disposal withdraws the service, cancels runs, and awaits them and home cleanup before releasing its injected services. Explicitly retained homes remain the caller’s cleanup responsibility.

`captureProbationFiles(workspace, ProbationCaptureConfig(input))` captures regular workspace files in stable path order after all writers stop. It records a SHA-256 digest of complete bytes and retains UTF-8 content up to `maxFileContentBytes` (default 65536); larger files have null content. Symlinks, special files, and incomplete reads make capture invalid. This utility does not provide execution isolation.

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

### Skill promotion

`createSkillPromotionPlugin({ files, tools, execution })` provides `ctx.skillPromotions`. It requires `storageDomain`, `humanInbox`, and `roleTemplates`, and the default workforce plugin does not start it. `SkillPromotionConfig` requires `ownerPrincipal`, `temporaryRoot`, and `mode` (`replay`, `live`, or `record`). `retainHomes` defaults to false, `maxDraftBytes` to 65536, `maxCandidates` to 256, and `approvalDays` to 7. The execution provider is required; the plugin never runs a skill outside it.

A resident submits one SKILL.md draft for one role template. The name stays withheld until it is `shared`. `evaluate` grades the template evaluation tasks whose tags intersect the skill name and its frontmatter tags. The run uses `ProbationRunner` and a shadow workforce record, so it cannot complete a resident's real probation. A promotion request is accepted only after a concluded `live` run in which every mandatory grader scores 1, every task outcome is `completed` inside its token and wall budget, and the unweighted mean is at least the last promoted score. The first promotion of a name has no floor. The task `passThreshold` is not this bar. Replay and record store the evaluation and cannot promote. The owner approves promotion, revocation, and demotion in the human inbox. Each decision registers the next role-template version and appends a changelog row. `evaluate` passes the execution provider an immutable candidate (`name`, `revision`, `markdown`, SHA-256) that it must run for the resident, and stores the digest, revision, and evidence version with the evaluation. The approval request names the digest. Promotion, approval, and loading all bind to those bytes; a changed byte refuses the promotion. Settlement reads the latest role template and replans from it, so a version added after a failed write cannot leave the template and the line disagreeing. A request stores its identity before the inbox item is posted, and a retry adopts the item already posted. `createSkillLoaderPlugin()` (needs `skills` and `skillPromotions`) registers a `ctx.skills` gate and a provider: names without an approved copy resolve through no provider, and a shared name resolves only to its approved bytes.

| Member | Purpose |
|---|---|
| `submit(input)` | Store a candidate draft. A shared draft must be demoted before it can be replaced. |
| `evaluate(id)` | Grade the tagged subset. An empty subset is stored as inconclusive and then refused. |
| `requestPromotion(id, by)` / `settlePromotion(id)` | Ask the owner to share the draft, then apply the inbox decision. |
| `requestChange(id, kind, reason, by)` / `settleChange(id)` | Ask the owner to revoke or demote a shared skill, then apply the inbox decision. |
| `shared(templateId)` / `withheld(templateId)` | Names that may be loaded, and names a loader must refuse. |
| `visibility()` / `onChange(listener)` | Approved skills with verified digests plus the names that must not resolve, and a change notification for loaders that cache it. |
| `changelog(templateId, name)` / `decisions(subjectId)` | Version rows for one skill, and the decision log for one line. Rows of one version sort by kind. |

<a id="understand-the-implementation"></a>
## Understand the implementation

`registerOffboarding` journals original Session digests and CAS tokens before handoff, then runs draft export, revocation, budget closure and archival. The organization system profile enables the `offboarding` block with a draft `spaceId` and positive memory `factPageSize`. The active Space owner receives a private knowledge draft and reviews it before publication. Open work goes to the current circle coordinator, or the owner when the coordinator is departing or the circle has no assigned coordinator. An agent successor must be active, unfrozen, and allowed `assignment` use. When Duty has paused the successor and the handoff notice cannot be delivered, offboarding continues and alerts the responsible human (`workforce-handoff-undelivered`) to tell the successor after resuming it; other delivery failures stop the run. The profile’s rehire approval carries no resource grants. Deployments with other reviewer, principal or grant policies can install `createOffboardingHostPlugin` with explicit resolvers. Both adapters require the real lifecycle, Space, memory, bus and JSONL providers. Before the host is published, it pauses duties and freezes admissions for every resident whose workforce record is still `offboarding`, so a restart after that transition and before the freeze cannot admit the resident. Admission reopens only after this reconciliation succeeds. A failure, such as an offboarding record without human approval or a failed pause, fence, or flush, is logged; the host is not published, every resident stays refused, and the rest of Workforce stays mounted. An approved offboarding durably freezes admission under its inbox request before committing the Workforce transition. After an interruption before that commit, retry the approved request or have the owner dismiss that proposal to release its fence. Rehire releases the completed offboarding's fence after fresh grants are restored. Editor freezes remain in force until an editor releases them. The adapter includes future commitments, transfers each obligation with an atomic receipt, creates an independently private librarian draft, and revokes pending decisions, charter scopes, Space access, bus subscriptions, and the resident's credential grants in domain `workforce_credential_grant`. A revoked grant id stays revoked. Rehire installs only the credential names on the new approval, each under a new id. Shared provider secrets remain stored. Failures retain admission exclusion and the original journal. `RoleAssembler.reassemble` calls `workforceOffboarding.reassemble` when that provider is installed, and throws `ReassemblyUnavailable` when it is not. The call happens after the service consumes a new rehire approval; only explicitly approved memberships, charter scopes, credential names, and bus access return.

Requisitions, signals, and daily circle load live in domain `requisition`. Resident records and proposals live in domain `workforce_record`. A transaction never spans the two. A record's `history` holds every transition with its time, actor, and the inbox item that authorized it, and review entries between them.

**Admission and credential gates.** The workforce plugin provides `ctx.workforceAdmission` and registers it with `ctx.residents.registerAdmissionPrecondition` and, when `ctx.duties` exists, `ctx.duties.registerLifecycleAdmission`. While the offboarding host reconciles at startup, every thread open, bound Session use, and duty delivery is refused. Afterwards `refusal(id, use)` decides from the record. Records in `requisition`, `assembly`, and `probation` allow only `thread` use (the resident's own threads and duties); `active`, `improvement`, and `dormant` also allow `assignment` (A2A exposure and offboarding successors); `rejected`, `offboarding`, and `archived` allow neither. A resident with no record is allowed, except that `assignment` is refused while a pending assembly may have provisioned it; when the assembler cannot name provisioned residents, every unrecorded resident is refused. A failed or ended probation archives only the Workforce record, because `residents.archive` needs a persona-page editor's approval that probation settlement does not have; these checks refuse the resident. Every composition that mounts Workforce registers the credential-grant ledger as a `ctx.credentials` access grant and provides it as `ctx.workforceCredentialGrants`, with or without `offboarding`. A Session is attributed to the resident bound to it or to its nearest bound ancestor, so subagent and fork Sessions get the same decision; an unreadable parent denies. The ledger governs only names it manages: a name is managed once any ledger row for it exists, active or revoked and for any resident. A credential read or record replacement made under a resident-attributed initiating Agent for a managed name succeeds only when that resident has an active grant for that exact name; a missing or revoked grant denies, so offboarding revocation keeps denying the names the resident held. Names with no ledger row (provider API keys and other infrastructure references) stay allowed to residents, and residents hired before this change, who have no rows, keep their previous access. A call with no resident initiator is unchanged, so detached work that runs outside an initiating Agent is not gated by the ledger. The role assembler writes grants for the requisition's optional `credentials` names in the `credential-grants` step after the resident exists, so hire, rehire, and the credential service read one ledger; a requisition that names credentials fails the step when the ledger is not open.

**Access removal.** `ctx.residentRevocation` removes a resident's access without depending on the lifecycle that decided it. It is published once duties, resident controls, the agent bus, the human inbox, Space, and Session persistence are mounted; offboarding is not required. `freezeAndDrain` fences admissions and flushes Session logs. `revoke` removes credential grants, bus participation, pending inbox approvals, charter scopes, Space page grants, and Space membership, in that order; clearing scopes needs the human approval the caller supplies. Every step is replayable. Before publication the service reads `pendingOffboardings(records)` and pauses and fences each unfinished removal again. If that fails, the error is logged, `ctx.residentRevocation` stays unpublished, every resident stays refused until the cause is repaired and Workforce restarts, and Workforce keeps its admission and credential gates mounted. Offboarding delegates its revocation and reconciliation steps to the same implementation.

**Session integrity.** `captureOffboardingGenerations` and `verifyOffboardingGenerations` read every canonical JSONL generation, including compressed files. Changed bytes, added or removed generations, unreadable artifacts, and concurrent writes refuse verification with `OffboardingIntegrityFailed`. The integrating offboarder must exclude writers, resolve every resident Session directory through its persistence provider, and retain the original snapshot durably across retries. The registered offboarder uses these helpers before and after cleanup.

**Approval.** A standing requisition needs the owner. A temporary requisition lasts at most `temporaryMaxDays`, asks for read access only, and sets a daily cost limit within `temporaryMaxDailyCostUsd`; the circle coordinator may also approve it. An approval settles one revision: `decide` carries the revision the decider reviewed, and a revision after that makes the earlier approval `StaleApproval`. A decision already recorded in the inbox by the same person is adopted, so a crash between the inbox write and the requisition write is repaired by repeating `decide`.

**Guards.** The drafter cannot approve its own requisition (`SelfApproval`); a drafter may withdraw it by rejecting. The owner may approve a requisition the owner drafted. An agent cannot request scopes beyond its own charter (`WorkforceAuthorityWidened`). A resident cannot propose offboarding its own reviewer (`ReviewerProtected`); the reviewer comes from the requisition. Offboarding and rehire need an approval whose `requestId` is the proposal's inbox item, recorded in the inbox as approved by the owner, unused (`ApprovalReplayed`), and issued after the resident's last change (`StaleApproval`). `maxHiresPerWeek` and `maxHeadcountPerCircle` refuse the approval and the assembly (`HireLimitReached`).

**Intake.** `scanCapabilityGaps` records one `capability-gap` signal for each task call without bids. `recordLoad` records a circle's active threads per member; the third consecutive UTC day above `overloadThreadsPerMember` raises one `overload` signal. A workforce resident drafts a requisition with `signalId`, which marks the signal `drafted`.

**Assembly and offboarding steps.** The service commits an intent in `workforce_record.assemblies` before provisioning; success replaces it with a resident record. Retry `assemble` after failure or restart; the assembler must return the same resident for the same requisition. Rehire atomically consumes approval, commits `assembly`, and saves a `rehires` entry before calling the assembler. Repeat `rehire` with the same owner and inbox request after failure. Reassembly uses the original inbox decision time, and the Host skips a charter revision when the approved scopes are already in place. Reassembly must be idempotent and must never restore access while the record is `archived`. Pending rehire blocks probation. `registerOffboarder` adds idempotent steps that run in order; failure leaves `offboarding` until `resumeOffboarding` or `offboard` with the original owner and request succeeds. `rejectProposal(id, by)` lets the owner dismiss a pending proposal by removing it, even when its inbox item is already closed; the resident record stays unchanged.

`workforceOffboarding.progress(resident, requestId)` reads the committed phases of one approved offboarding, its baseline work counts, and the latest failed stage if recorded. It returns no receipt for an untracked request. The first completion checkpoint follows durable baseline capture. `OffboardingFailed` retains the operation error as its cause and reports a failure to save the checkpoint separately. Retrying resumes at the first unfinished cleanup phase. It repeats the admission freeze and Session integrity checks. The archive phase is recorded after the final integrity check.

**Role assembly.** `RoleAssembler` pins the template version in `role_template.assembly_progress` on the first attempt, so a later registration does not change a retry. It then runs these steps in order, and each step looks up its own earlier output before acting: gate on approval, ensure the registry role, create the persona page, provision the resident in `probation` with the template's duties, autonomy, and budget, assign the role seat, and open the budget account (`budget-<residentId>`, daily cap, monthly cap, and breaker in micros). A failure wraps the cause in `AssemblyStepFailed`; the service keeps the intent, so `assemble` resumes at the failed step.

**Provisioning approval.** `ResidentService.provision` needs a human approval. When the owner approved the requisition through the inbox, that decision is the approval. When an agent coordinator approved a temporary requisition, assembly posts one `approval` inbox item to the owner, keyed by requisition id and revision, and stays in `assembly` with `ProvisioningApprovalPending`. With `resumeOnDecision`, deciding the item resumes assembly; otherwise repeat `assemble`. A rejection throws `AssemblyRefused`, which moves the requisition to terminal `rejected`, frees the slot, and stores the reason in `cancellation`. A replayed, stale, or foreign decision throws `ProvisioningApprovalInvalid`. An expired item is replaced by one with a `retry` suffix.

Temporary limits are checked again at approval and before an assembly intent is saved. An expired temporary requisition without an intent moves to terminal `rejected`, releases its headcount reservation, and stores `cancellation` with the time and reason while preserving the original approval. A saved intent remains resumable after expiry or changes in capacity. Requisition items reject default pressure phrases plus the inbox's configured phrases when exposed by its optional `urgencyPhrases` property and include kind, expiry, scopes, tools, budget, and reviewer in `basis.diff`. `role-removed` requires that recorded role to have disappeared; records without a role ID cannot establish removal. `failed-improvement` requires a below-target review after the current improvement transition. Only humans may propose `other`.

Assembly validates charter references and autonomy rules through the resident registry before creating roles or persona pages. A deterministic charter refusal throws `AssemblyRefused`, rejects the requisition, and releases its reservation; resolver failures remain retryable. Seat assignment uses `assignVacant` so it cannot replace an incumbent. The workforce record takes `roleId` from the provisioned resident’s charter. Template registration stores parsed charter fields, discarding unknown nested properties.

`offboard` rechecks the reason before executing persisted proposals. `OffboardingNotDue` leaves the proposal pending and the record unchanged.

Each source read releases its timeout and cancellation listener on success, failure, timeout, or close.

**Scorecards.** Domain `scorecard` holds one card per resident and review period; transactions never span it and the other domains. The routine reads the latest full period of `scorecardPeriodDays` days aligned to the Unix epoch. A resident is scored when it is `active` or `improvement` and was hired before the period ended. A metric is `met` or `missed` against its limit, `no-data` when the source reports `sample` 0 (ratios and cost only), and `no-source` when none is registered; the last two never count as misses. A card is `below` when at least `scorecardMinMissedMetrics` metrics are missed. A resident with no `met` or `missed` metric gets no card and appears in `skipped`. A source that throws, returns an invalid reading, or takes longer than `scorecardSourceTimeoutSeconds` stores no card for that resident, appears in `failed`, and is retried at the next run; other residents are still scored. Each run first finishes cards of earlier periods that were stored but not applied, then scores the latest period. A routine tick is skipped while the previous run is unfinished. Closing the plugin abandons queued runs and the source read in flight, so a source that never answers cannot block unloading. Applying a card records a review period through `ctx.workforce.review`, labelled with the period's UTC dates. When the card and the immediately preceding applied card are both `below` and the resident is `active`, it calls `startImprovement` with one target per missed metric. A `meets` card ends improvement through `review`. Each step repeats safely, so a failure between steps is finished by the next run. A resident still `below` after `scorecardImprovementPeriods` periods in improvement is marked `exhausted`, and only then is `failed-improvement` offboarding due: `proposeOffboarding` needs that many `below` reviews since the current improvement began; the package never proposes offboarding, which stays a human decision through `proposeOffboarding`.

**Charter and skill trials.** Domain `experiment` (version 1, table `trials`) stores one trial per row, apart from `workforce_record` and `scorecard`. The plugin timer calls `run` every `experimentCheckMinutes`. Each version's time in effect is scored with `ctx.scorecards.measure`. Safety events are summed; the other six metrics are averaged by sample. A utilization reading with sample 0 counts as 0, and a rate with no positive sample stays unmeasured. Charter amendments, decision-log writes, and trial updates are separate transactions, so a failure between them is finished by the next `run`. When duties are loaded, the plugin registers `beforeDelivery`, which calls `noteTrigger` before the trigger message is queued. The assignment's trigger id is the event id. `at` is the application time; without it, the clock after the charter amendment commits is used; `occurredAt` is the source-event time and is not used for scorecard windows, which use `appliedAt`. Application before the trial start is rejected and the duty hook drops the event; a source time before the start is assigned at the clock while the trial is running. The returned assignment includes identity fields that the row stores with the assignment. The hook copies them onto the queued message, and `resident:identity` renders that snapshot for the message even after a later assignment amends the live charter. Hooks for one resident and duty still finish one delivery before the next hook starts. `run` only notices a partial ledger page. Closing waits for a charter amendment or decision write that already started, stores the assignment or decision when that write commits, and then releases the experiment domain. A duty-ledger page that is full or contains a malformed admitted trigger marks the trial partial, and settlement restores the charter captured at the start. A metric counts toward the winner only when both versions have at least `experimentMinSample` observations; the outcome stores each value and sample either way.

**Skill promotion.** Domain `skill_promotion` stores one line per role template and skill name, plus decisions, change requests, and changelog rows. Evaluation builds a shadow workforce record in `probation` and calls `ProbationRunner`; that record's `completeProbation` returns the shadow and does not archive a resident. Only a concluded `live` run can be promoted: every `must` grader scores 1, every selected task's outcome is `completed` inside its token and wall budget, and the unweighted mean is greater than or equal to the last promoted score. The owner must approve promotion, revocation, and demotion; the inbox item is addressed only to `ownerPrincipal`. Settlement registers the next role-template version, then writes the skill line, changelog row, and decision. A crash between those writes leaves the line `applying`, which stays withheld until settlement is repeated. A role-template version that was registered is not removed. Revocation and demotion keep the score floor. A revoked line must be submitted again before evaluation. `shared` returns only names in status `shared`. The loader plugin enforces them in `ctx.skills`: the gate is name-level and global to the registry, so a name with a line here and no approved copy resolves through no provider. Seed skills already listed on a template are not withheld.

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

The turn that consumes a duty trigger renders `resident:identity` from the identity stored on that message. A later assignment can amend the live charter before that turn. A turn whose message has no experiment identity renders the live charter. This package adds no tool declaration. The duty-trigger source records the assigned identity in the Session. [tool-workforce](../tool-workforce/README.md) exposes `workforce_draft_requisition`, `workforce_propose_offboarding`, and `workforce_read` to a resident. Skill promotion writes no prompt; the owner reads the approval in the human inbox.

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
- The shipped baseline has 30 tasks. Its tests use synthetic offline pass/fail controls, explicitly named `.synthetic.*`; these exercise graders and are not reviewed live records or Session replays. The probation execution provider, real seeding/model/judge execution, and replay Sessions are not included. The runner requires an explicit provider; no real probation can run from the default workforce composition. Existing same-world sandbox read access and temporary-directory writes do not protect evaluation artifacts. The role-evaluation Agent Note remains proposed until real isolation and execution acceptance pass.
- Synthetic seed records still need translation into the owning service APIs, generated entity ids need grader-reference binding, and PM deadline history needs actual seeded bus envelopes.
- Offboarding steps register on the workforce service.
- The default workforce plugin does not load `ctx.skillPromotions`. The caller supplies the execution provider. There is no unconfined fallback.
- Enforcement needs `createSkillLoaderPlugin()`; without it `ctx.skills` is unchanged. The gate is not scoped to one resident or template: a name that is shared in one template resolves to that approved copy for every viewer. Skills already listed on a seed template are not withheld unless a line uses the same name.
- A shared draft cannot be replaced until the skill is demoted. A revoked skill must be submitted again before it can be evaluated.
- A failed write after the inbox accepts an approval leaves one open item; the retry adopts it by its stored request identity. A `requesting` change accepts only an identical retry. The inbox refusing the text removes the change.
- A line left `applying` stays withheld until settlement is repeated. Role-template versions already registered are not removed.
- Replay and record store evaluations and cannot promote. Approval text is rejected when it contains an inbox pressure phrase. The skill body is not copied into that text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Trial rows use a new domain named `experiment` so writes do not bump the in-flight `workforce_record` and `scorecard` schemas. That name is not in the settled identifier list. `ExperimentId` is the trial's branded id. Charter amendments, decision-log writes, and trial updates are not one transaction; `run` retries the step that did not finish.

</details>
