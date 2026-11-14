---
description: "Workforce: the nine-state resident lifecycle, requisitions with owner approval through the human inbox, role templates, assembly, and approval guards."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-workforce

English | [中文](README.zh.md)

## Summary

`ctx.workforce` governs how a resident is hired, evaluated, improved, put to sleep, offboarded, archived, and rehired. A requisition asks for a new resident and is approved through the human inbox. Every state change follows one closed transition table and writes history. Guards stop a requester from approving its own requisition, a resident from widening authority, and a resident from offboarding its reviewer.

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

<a id="understand-the-implementation"></a>
## Understand the implementation

Requisitions, signals, and daily circle load live in domain `requisition`. Resident records and proposals live in domain `workforce_record`. A transaction never spans the two. A record's `history` holds every transition with its time, actor, and the inbox item that authorized it, and review entries between them.

**Approval.** A standing requisition needs the owner. A temporary requisition lasts at most `temporaryMaxDays`, asks for read access only, and sets a daily cost limit within `temporaryMaxDailyCostUsd`; the circle coordinator may also approve it. An approval settles one revision: `decide` carries the revision the decider reviewed, and a revision after that makes the earlier approval `StaleApproval`. A decision already recorded in the inbox by the same person is adopted, so a crash between the inbox write and the requisition write is repaired by repeating `decide`.

**Guards.** The drafter cannot approve its own requisition (`SelfApproval`); a drafter may withdraw it by rejecting. The owner may approve a requisition the owner drafted. An agent cannot request scopes beyond its own charter (`WorkforceAuthorityWidened`). A resident cannot propose offboarding its own reviewer (`ReviewerProtected`); the reviewer comes from the requisition. Offboarding and rehire need an approval whose `requestId` is the proposal's inbox item, recorded in the inbox as approved by the owner, unused (`ApprovalReplayed`), and issued after the resident's last change (`StaleApproval`). `maxHiresPerWeek` and `maxHeadcountPerCircle` refuse the approval and the assembly (`HireLimitReached`).

**Intake.** `scanCapabilityGaps` records one `capability-gap` signal for each task call without bids. `recordLoad` records a circle's active threads per member; the third consecutive UTC day above `overloadThreadsPerMember` raises one `overload` signal. A workforce resident drafts a requisition with `signalId`, which marks the signal `drafted`.

**Assembly and offboarding steps.** The service commits an intent in `workforce_record.assemblies` before provisioning; success replaces it with a resident record. Retry `assemble` after failure or restart; the assembler must return the same resident for the same requisition. Rehire atomically consumes approval, commits `assembly`, and saves a `rehires` entry before calling the assembler. Repeat `rehire` with the same approval after failure. Reassembly must be idempotent and must never restore access while the record is `archived`. Pending rehire blocks probation. `registerOffboarder` adds idempotent steps that run in order; failure leaves `offboarding` until `resumeOffboarding` succeeds.

**Role assembly.** `RoleAssembler` pins the template version in `role_template.assembly_progress` on the first attempt, so a later registration does not change a retry. It then runs these steps in order, and each step looks up its own earlier output before acting: gate on approval, ensure the registry role, create the persona page, provision the resident in `probation` with the template's duties, autonomy, and budget, assign the role seat, and open the budget account (`budget-<residentId>`, daily cap, monthly cap, and breaker in micros). A failure wraps the cause in `AssemblyStepFailed`; the service keeps the intent, so `assemble` resumes at the failed step.

**Provisioning approval.** `ResidentService.provision` needs a human approval. When the owner approved the requisition through the inbox, that decision is the approval. When an agent coordinator approved a temporary requisition, assembly posts one `approval` inbox item to the owner, keyed by requisition id and revision, and stays in `assembly` with `ProvisioningApprovalPending`. With `resumeOnDecision`, deciding the item resumes assembly; otherwise repeat `assemble`. A rejection throws `AssemblyRefused`, which moves the requisition to terminal `rejected`, frees the slot, and stores the reason in `cancellation`. A replayed, stale, or foreign decision throws `ProvisioningApprovalInvalid`. An expired item is replaced by one with a `retry` suffix.

Temporary limits are checked again at approval and before an assembly intent is saved. An expired temporary requisition without an intent moves to terminal `rejected`, releases its headcount reservation, and stores `cancellation` with the time and reason while preserving the original approval. A saved intent remains resumable after expiry or changes in capacity. Requisition items reject default pressure phrases plus the inbox's configured phrases when exposed by its optional `urgencyPhrases` property and include kind, expiry, scopes, tools, budget, and reviewer in `basis.diff`. `role-removed` requires that recorded role to have disappeared; records without a role ID cannot establish removal. `failed-improvement` requires a below-target review after the current improvement transition. Only humans may propose `other`.

Assembly validates charter references and autonomy rules through the resident registry before creating roles or persona pages. A deterministic charter refusal throws `AssemblyRefused`, rejects the requisition, and releases its reservation; resolver failures remain retryable. Seat assignment uses `assignVacant` so it cannot replace an incumbent. The workforce record takes `roleId` from the provisioned resident’s charter. Template registration stores parsed charter fields, discarding unknown nested properties.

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

This package adds no prompt text, tool declaration, or Session event. [tool-workforce](../tool-workforce/README.md) exposes `workforce_draft_requisition`, `workforce_propose_offboarding`, and `workforce_read` to a resident.

#### Token effect

No model request gains tokens from this package.

#### KV Cache effect

This package does not change a model request, so it leaves an already reusable prompt prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A temporary resident's `expiresAt` is stored. No timer proposes offboarding when it passes.
- Overload samples come from the caller of `recordLoad`. The package does not measure circle load itself.
- An agent coordinator's approval of a temporary requisition leaves the owner's inbox item open. The item later fails with `RequisitionNotPending`.
- A requisition whose inbox item expired cannot be decided. Revise it to post a new item.
- Rehire keeps the resident's original `kind` and `expiresAt`.
- A failed requisition write after the inbox accepted its item leaves an open inbox item that no requisition refers to.
- Offboarding of a temporary resident also needs the owner's approval.
- Probation runs, scorecards, and the offboarding steps belong to later packages that register on this service.
- `RoleAssembler.reassemble` throws `ReassemblyUnavailable`; rehire needs an assembler from a later package.
- Seed templates use schedule triggers only, and templates for roles outside the standard evaluation classes choose the nearest class.
- Persona pages are created as `content` pages with the owner as actor.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
