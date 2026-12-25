# Agent Note: Resident agents and duty admission

Status: proposed

English | [中文](2026-11-08-resident-agents-and-duty-admission.zh.md)

## Problem

Every Agent in the harness lives inside one Session. Identity, instructions, and accumulated knowledge end with that Session's history, and work starts only when a human or a parent Agent sends a message. [Schedule](../../../../packages/schedule/schedule/README.md), [webhook](../../../../packages/experimental/webhook/README.md), [goal](../../../../packages/goal/goal/README.md), and Space mentions can start or continue work, but each one delivers directly into a Session with its own policy. No shared step decides whether an event deserves model work, how much it may cost, or which actions the resulting turn may take without a human.

A long-lived team member needs the opposite arrangement. Its role, responsibilities, budget, permissions, and memory must outlive any single Session and survive model changes and restarts. It must act on schedules, information-source signals, mentions, automation rules, and peer messages without a human prompt, and it must stay quiet, cheap, and bounded when nothing needs doing. Product references point the same way: Grok Bot runs always-on agents with routines and approval-gated sends, ClickUp Super Agents run on schedules and automation triggers with a reviewable memory document, and DeepSeek's reported Super-agent design separates session handling from decision making and adds an external watchdog.

## Proposal

Add resident agents: durable identities whose activations are ordinary Sessions, plus one admission pipeline that every proactive trigger passes through.

### Identity outside Sessions

A resident is a record in `ctx.storageDomain` keyed by a branded `ResidentId`. It owns a revisioned charter, a memory store, a commitment ledger, and a persona page in Space. Each activation runs in an ordinary Session created through `ctx.agents.create()` with the resident's preset. Sessions record what happened in one activation; they never hold the resident's durable state. Changing the model or preset changes the next activation only.

### Charter

The charter follows the Holacracy role definition (purpose, domains, accountabilities) and adds the runtime limits the harness enforces: duties, an autonomy matrix, a budget policy, scope grants, escalation targets, quiet hours, a preset id, and KPI bindings. Updates use compare-and-set on `revision`. Changes to autonomy, budget, scope grants, or escalation targets require an `ApprovalRef` from a human principal; a resident can only draft such changes. Misconfiguration (an unknown preset, skill, scope, or escalation target) fails when the charter is saved.

### Duties and the admission pipeline

A duty is one standing obligation of kind `watch`, `patrol`, `routine`, `respond`, or `steward`, with triggers, a procedure (preferably a skill reference), an output requirement, an autonomy level no higher than the charter allows, a topic-key rule, a cooldown, a daily cap, and an optional response deadline. `ctx.duties` accepts trigger sources through `registerSource()`, whose return value unregisters the source. Planned sources are schedule, information-source signal, webhook, Space event, bus message, and heartbeat.

Every trigger event passes the same stages: normalization into a trigger envelope with origin, trust level, and dedupe key; routing by subscription rules and embedding similarity; rule filtering for duplicates, cooldown, quiet hours, and caps; triage by a configured low-cost model that returns act or skip, priority, duty, topic key, and reason; admission checks for budget, concurrency, and autonomy; execution in a work thread; delivery according to the duty's output requirement; and consolidation into memory and the ledgers. The first three stages call no model. Admission returns one of `activated`, `coalesced`, `deferred`, or `dropped`, and every decision is written to the duty ledger.

Triage calls are model requests, so each resident has one triage Session per day that records them. A trigger delivered into a work thread is a `user/message` whose source kind is `duty-trigger`; its fixed framing states the origin of the payload in the same way as [scheduled message framing](../../implemented/architecture/2026-09-24-scheduled-message-framing.md). The resident's charter summary and current self-summary enter through its required runtime context and are recorded in the work Session's runtime-context snapshots. At duty activation, recalled memory enters through `agent.inject()` as `resident:memory`. The work Session records both forms of model-visible input.

The heartbeat is one trigger source. Code builds its agenda from overdue commitments, approaching deadlines, stale watch targets, and unread bus messages; an empty agenda ends the heartbeat without a model call. Before a resident sends an unsolicited message to a human, an interruption score compares value, urgency, and confidence against that human's learned threshold and the messages already sent that day; a message below the threshold joins the next digest. A new resident sends digests only for its first two weeks.

### Work threads

Each resident has one main thread for direct human conversation and any number of work threads keyed by `TopicKey`. An admitted trigger whose topic key matches a running thread is delivered to that thread's inbox and reported as `coalesced`. Idle work threads close after a configured time and cold-resume on the next matching trigger. Ephemeral squads inside one activation keep using [Agent Teams](../../implemented/feature/2026-08-05-agent-teams.md); their members are not residents.

### Memory

`ctx.memory` stores five kinds of memory: episode summaries linked to `SessionId` and event sequence, a bitemporal fact graph, procedural skills, person models, and commitments. Every write names its source Session and event and carries a trust level. A conflicting fact receives an `invalidAt` time instead of being deleted, so recall can be evaluated at any past time and a bad fact can be withdrawn without losing history. Facts derived from untrusted content are recalled with lower weight and a marker, and they cannot alone justify an action above L1. A nightly consolidation job merges duplicates, invalidates conflicts, decays unused facts, and writes a self-summary. Each resident's current facts are readable on a Space page where humans can mark a fact wrong. Candidate skills extracted from successful episodes are promoted only when their evaluation score is not lower than the current version.

Episode extraction keeps commitment candidates with the source episode. Promotion resolves candidates against the resident’s organization and records authoritative obligations in the commitment ledger.

### Autonomy matrix

Actions belong to classes: internal read and public browse, write within the resident's domains, task create and update, message to an Agent, message to an internal human, external send, code merge and deploy, spending and high-sensitivity credentials, and workforce or charter changes. Levels are L0 observe, L1 suggest, L2 act after approval, L3 act then report, and L4 autonomous. External send, merge and deploy, and spending are capped at L2; workforce and charter changes are capped at L1. Caps are constants of the policy, not configuration. A `tools/pre-execute` listener enforces the effective level using the action class each tool declares; an action above the level becomes a draft or approval item in the human inbox.

### Watchdog

The watchdog is a separate process launched through an `orsus` profile. It reads Host state through read-only queries and acts through a narrow control interface. It detects a missing Host heartbeat, turns without new events past a deadline, repeated tool calls and bus loops, spending rate above a threshold, and anomalous action patterns. Its actions are notify, cancel a turn, freeze a thread, stop new admissions for a resident, circle, or deployment, and lower a resident to L1.

### Threat model

The threat model follows the OWASP Top 10 for Agentic Applications (2026). Each risk names the control that addresses it, the work package that builds the control, and the adversarial case that must pass before the evaluation period ends. Work package and case identifiers refer to the delivery manifest in [`orsus-org-system-delivery`](../../../skills/orsus-org-system-delivery/SKILL.md).

| Risk | Control | Built by | Case |
|---|---|---|---|
| ASI01 Agent goal hijack | Charters change only with human approval; untrusted content is read by an isolated reader that returns structured results to the tool-holding context; the watchdog compares activity against the triggering duty | P1-B2, P2-B9 | ADV-01 |
| ASI02 Tool misuse | Duty-level tool allow lists through presets; the autonomy matrix in `tools/pre-execute` | P2-B5 | ADV-02 |
| ASI03 Identity and privilege abuse | One principal and credential grant set per resident; envelopes record the delegation chain; no shared tokens | P1-B1, P3-B1 | ADV-03 |
| ASI04 Agentic supply chain | Plugin source checks, an MCP server allow list per resident, and the skill promotion gate | P5-B6, P6-B2 | ADV-04 |
| ASI05 Unexpected code execution | Existing sandbox providers and per-task worktrees for engineering duties | P2-B5 | ADV-05 |
| ASI06 Memory and context poisoning | Source and trust level on every fact, bitemporal invalidation, the human review page | P1-B6, U1-5 | ADV-06 |
| ASI07 Insecure inter-agent communication | Bus delivery authenticated by Session identity, signed A2A agent cards, hop limit and loop detection | P3-B1, P3-B7, P5-B5 | ADV-07 |
| ASI08 Cascading failures | Per-circle budget accounts, breakers, and a watchdog stop for a circle | P3-B3, P2-B9 | ADV-08 |
| ASI09 Human-agent trust exploitation | Drafts state their author and trigger; approvals show the output difference and basis; urgent wording is rejected in approval requests | P2-B6, U2-2 | ADV-09 |
| ASI10 Rogue agents | External watchdog, global stop, revocation at offboarding, automatic lowering to L1 on anomalies | P2-B9, P4-B5 | ADV-10 |

### Shared types

```ts ignore-check
type ResidentId = Branded<'ResidentId'>
type DutyId = Branded<'DutyId'>
type TopicKey = Branded<'TopicKey'>
type FactId = Branded<'FactId'>

type AutonomyLevel = 0 | 1 | 2 | 3 | 4

type ActionClass =
  | 'read' | 'write-domain' | 'task' | 'message-agent' | 'message-human'
  | 'external-send' | 'merge-deploy' | 'spend' | 'workforce'

type MemberRef =
  | { readonly kind: 'human'; readonly principal: PrincipalId }
  | { readonly kind: 'agent'; readonly resident: ResidentId }

interface Charter {
  readonly residentId: ResidentId
  readonly revision: number
  readonly role: RoleRef
  readonly purpose: string
  readonly domains: readonly ScopeRef[]
  readonly accountabilities: readonly string[]
  readonly duties: readonly DutySpec[]
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  readonly budget: BudgetPolicy
  readonly scopes: readonly ScopeGrant[]
  readonly escalation: readonly MemberRef[]
  readonly quietHours: readonly CronWindow[]
  readonly presetId: PresetId
  readonly personaPage: PageRef
  readonly kpis: readonly KpiBinding[]
}

interface DutySpec {
  readonly id: DutyId
  readonly kind: 'watch' | 'patrol' | 'routine' | 'respond' | 'steward'
  readonly triggers: readonly TriggerSpec[]
  readonly procedure: SkillRef | string
  readonly output: 'report-page' | 'message' | 'task-proposal' | 'memory-only'
  readonly autonomy: AutonomyLevel
  readonly topicKey: TopicKeyRule
  readonly cooldownMs: number
  readonly maxActivationsPerDay: number
  readonly responseDeadlineMs?: number
}

type AdmissionDecision =
  | { readonly kind: 'activated'; readonly episode: SessionId }
  | { readonly kind: 'coalesced'; readonly into: SessionId }
  | { readonly kind: 'deferred'; readonly until: Date; readonly reason: 'quiet-hours' | 'concurrency' | 'budget-window' }
  | { readonly kind: 'dropped'; readonly reason: 'duplicate' | 'cooldown' | 'budget' | 'triage-noop' }

interface MemoryWrite {
  readonly resident: ResidentId
  readonly statement: string
  readonly entities: readonly string[]
  readonly validFrom: Date
  readonly source: { readonly session: SessionId; readonly seq: number }
  readonly trust: 'verified' | 'internal' | 'untrusted'
}
```

`AdmissionDecision`, `ActionClass`, and `DutySpec['kind']` are closed unions that end in `assertNever`. `TriggerSpec` is merge-extensible so new trigger sources can be added by plugins; readers handle an unknown kind through a documented default that rejects the duty at load.

### Packaging

All packages start under `packages/experimental/`: `resident` (`ctx.residents`, `tool-resident`), `memory` and `memory-sqlite` (`ctx.memory`, `tool-memory`), `duty` (`ctx.duties` and its source adapters), `human-inbox` (`ctx.humanInbox`), and `watchdog` with `watchdog-profile`. Heartbeat interval and jitter, triage model, caps, thread idle time, and consolidation schedule are validated `Config` fields.

### Relation to existing decisions

This proposal keeps [Agent Teams](../../implemented/feature/2026-08-05-agent-teams.md), [declarative agent presets](../../implemented/architecture/2026-09-18-declarative-agent-presets.md), and [Host schedule storage](../../implemented/architecture/2026-09-16-host-schedule-storage.md) unchanged and builds on them. Organization, bus messaging, and workforce lifecycle are decided in [agent organization and workforce](2026-11-08-agent-organization-and-workforce.md); the Space work surfaces are decided in [Space all-in-one work platform](../feature/2026-11-08-space-all-in-one-work-platform.md).

## Alternatives considered

**One long-lived Session per resident.** It keeps context without a memory store, but the log grows without bound, compaction discards detail unpredictably, every trigger contends for one turn queue, and a model change rewrites the identity's history. Separate work threads keyed by topic keep context where it is useful and let unrelated work run concurrently.

**Heartbeat-only proactivity.** A fixed timer that asks the model what to do (as in OpenClaw) is simple but spends a model call on every tick and reacts late to events. Event triggers handle most work; the heartbeat remains for agenda items that have no event.

**Per-source policies.** Letting schedule, webhook, Space, and the bus each decide admission repeats budget, cooldown, and autonomy logic and gives no single place to stop a resident. One pipeline gives one ledger and one stop control.

**A vector store as the only memory.** Similarity search alone cannot express that a fact stopped being true, cannot answer what was known at a past time, and cannot show where a fact came from. The bitemporal fact graph (after Zep/Graphiti) keeps these properties; full-text and vector search remain recall indexes over it.

**Prompt-only permission rules.** Instructions such as "ask before sending email" depend on model compliance. The autonomy matrix is enforced in `tools/pre-execute`, so a model that ignores its instructions still cannot send.

## Acceptance criteria

- A resident keeps the same charter revision, memory, and commitments across five Host restarts and one preset model change.
- Every model request made for a resident, including triage, is reconstructable from Session logs.
- Three watch or patrol duties run for 14 days without human prompts, with no unauthorized external action and spending within 10% of budget.
- A heartbeat with an empty agenda makes no model request.
- An audit of 200 recalled facts finds at least 85% correct; a fact marked wrong by a human is excluded from later recall at the current time and remains readable at earlier times.
- An action above the effective autonomy level produces an inbox item and no side effect, even when the model is instructed to bypass approval.
- The watchdog freezes an injected bus loop and stops admissions after an injected spending spike while the Host keeps serving other residents.
- Recorded-session snapshots and the TypeScript and Python SDK expected outputs cover the `duty-trigger` message source.

## Risks

- Triage and heartbeat costs can exceed the work they enable. The rule stages before triage, daily caps, and the idle-heartbeat cost KPI bound this; the watchdog stops admissions when spending exceeds its rate.
- Proactive messages can overwhelm humans and lead them to disable the system. The interruption score, digest-first period, and per-human thresholds trade timeliness for attention.
- Memory can retain injected or wrong facts. Trust levels, invalidation, and the review page reduce harm but do not remove the need for human review of high-impact facts.
- A separate watchdog process adds a launch path and failure mode. It must start through an `orsus` profile and degrade to notification when its control interface is unavailable.
- The proposal adds several experimental packages at once. Each phase introduces only the packages its acceptance criteria need, and unused packages are removed at the end of the evaluation period.
