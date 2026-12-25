# Agent Note: Agent organization and workforce lifecycle

Status: proposed

English | [中文](2026-11-08-agent-organization-and-workforce.zh.md)

## Problem

[Agent Teams](../../implemented/feature/2026-08-05-agent-teams.md) coordinate a Lead and its named children inside one root Session. That fits a single task, but long projects and recurring work need a standing organization: several [resident agents](2026-11-08-resident-agents-and-duty-admission.md) grouped by responsibility, messaging each other across Sessions, sharing a task board with humans, meeting on a schedule, and changing headcount as work changes.

Without explicit structure, multi-agent systems fail in predictable ways. The MAST study of 1,642 traces groups failures into specification problems, inter-agent misalignment, and missing verification, and attributes most of them to system design. Grok Bot documents that bots can message each other with no switch to stop it. Adding and removing agents by hand also leaves orphaned tasks, credentials, and knowledge. The organization therefore needs owned roles, bounded communication, verified hand-offs, and a governed lifecycle for creating and retiring residents.

## Proposal

Add an organization registry, an agent bus, a task market on the project graph, a ritual scheduler, a budget ledger, and a workforce service that governs resident lifecycle.

### Circles and roles

`ctx.org` stores circles, roles, and assignments. A circle has a purpose, domains, members, and a coordinator role; circles may nest. A role is the charter template a resident fills. The coordinator sets priorities and assigns work inside the circle but does not hold exclusive execution rights. A chief-of-staff resident reports directly to the human owner, triages the owner's inbox, writes daily briefs, and turns spoken instructions into tasks or requisitions. Decisions that affect several circles use integrative decision-making: proposal, clarifying questions, reactions, amendment, and an objection round in which only harm or regression counts; two unresolved rounds escalate to a human.

### Agent bus

`ctx.agentBus` delivers envelopes between residents, circles, and threads. An envelope carries `from`, `to`, `threadId`, an act (`inform`, `request`, `accept`, `reject`, `handoff`, `cfp`, `bid`, `award`, `escalate`, `meeting`), content parts, references to tasks, page revisions, or signals, an optional deadline, a priority, a hop count, the causing envelope, and the budget account that pays for it. Fields align with A2A v1.0 messages and tasks so an adapter can bridge to external agents. Delivery reuses Agent inbox steering and cold resume; a delivered envelope is a `user/message` with source kind `bus-envelope` in the receiving work thread.

The bus enforces limits that do not depend on model behavior: a maximum hop count (default 6) after which the envelope escalates to the thread starter's coordinator or a human; per-pair and per-thread rate and token budgets that freeze a thread when exhausted; no replies to `inform` or `accept`; and causal-chain loop detection by the watchdog. Any human or coordinator can freeze a thread.

### Task market

Tasks remain project-graph and Space records. A coordinator publishes a `cfp` with skill tags, deadline, and acceptance criteria; residents answer with `bid` envelopes containing estimated cost, current load, and relevant history; the coordinator sends `award`, which becomes a `handoff` and a compare-and-set ownership change on the task. The initial award score is skill match times historical acceptance rate divided by estimated cost, scaled by load; a bandit selector may replace it when enough outcomes exist. Producer and reviewer must differ, reusing Space's existing rule that an independent reviewer did not take part in the output. A `cfp` with no bid before its deadline records a capability gap.

### Rituals

`ctx.rituals` schedules recurring meetings through [schedule](../../../../packages/schedule/schedule/README.md): an asynchronous daily stand-up (done, next, blocked), a weekly portfolio review with a generated pre-read, a monthly objective review that a human attends, optional sprint planning and review, an incident room with one commander, and a milestone retrospective that classifies failures by the three MAST categories. Every ritual writes a Space page; decisions go to a decision log and action items become tasks.

### Budget ledger

`ctx.budget` records model and tool spending per resident, circle, and project from `token-meter` and tool reports. Policies set daily and monthly caps and a spending-rate breaker per account. A tripped breaker stops new admissions for that account while in-flight turns finish.

### Workforce lifecycle

`ctx.workforce` owns these states: requisition, rejected, assembly, probation, active, improvement, dormant, offboarding, and archived.

- A requisition states purpose, accountabilities, skills and tools, KPIs, budget, and why existing members cannot take the work. Capability gaps, overloaded circles, new projects, and humans start requisitions; a workforce resident drafts them.
- A new standing resident requires human approval. A temporary resident (at most 14 days, read-only scopes, budget under a configured limit) may be approved by the circle coordinator. A resident cannot approve its own requisition, widen its own scopes, or offboard its reviewer.
- Assembly composes a role template (preset, persona, skills, default duties, default autonomy) from the preset registry, plugin market, and skill library. Probation runs the role's evaluation set (30 tasks across five role classes, specified in the role evaluation set Note) inside a sandbox.
- A scorecard every two weeks reports first-pass acceptance, cost per accepted task, deadline adherence, useful-proactive rate, peer feedback, safety events, and utilization. A score below threshold starts an improvement period.
- Offboarding starts after dormancy beyond the retention period (default 45 days), a failed improvement period, or a removed role, and requires human approval for standing residents. It transfers open tasks and commitments by `handoff`, exports still-valid facts to the knowledge base under their original access rules for a librarian resident to review, and revokes credentials, Space grants, bus subscriptions, and duty triggers.
- Archiving is logical. The resident record and its Sessions remain, and the resident can be rehired. Committed Session generations are never moved, overwritten, or deleted. Removing derived indexes after retention requires human confirmation.

### Shared types

```ts ignore-check
type CircleId = Branded<'CircleId'>
type ThreadId = Branded<'ThreadId'>
type EnvelopeId = Branded<'EnvelopeId'>
type RequisitionId = Branded<'RequisitionId'>
type BudgetAccountId = Branded<'BudgetAccountId'>

type EnvelopeAct =
  | 'inform' | 'request' | 'accept' | 'reject' | 'handoff'
  | 'cfp' | 'bid' | 'award' | 'escalate' | 'meeting'

interface Envelope {
  readonly id: EnvelopeId
  readonly from: MemberRef
  readonly to: ResidentId | CircleId | ThreadId
  readonly threadId: ThreadId
  readonly act: EnvelopeAct
  readonly parts: readonly ContentBlock[]
  readonly refs: readonly (TaskRef | PageRevisionRef | SignalRef)[]
  readonly deadline?: Date
  readonly priority: 'low' | 'normal' | 'high' | 'urgent'
  readonly hop: number
  readonly causedBy?: EnvelopeId
  readonly budgetRef: BudgetAccountId
}

type WorkforceState =
  | 'requisition' | 'rejected' | 'assembly' | 'probation' | 'active'
  | 'improvement' | 'dormant' | 'offboarding' | 'archived'
```

`EnvelopeAct` and `WorkforceState` are closed unions ending in `assertNever`.

### Packaging

New experimental packages: `agent-bus` (`ctx.agentBus`, `tool-agent-bus`), `org` (`ctx.org`), `task-market` (project-graph extension and tools), `rituals` (`ctx.rituals`), `budget` (`ctx.budget`), and `workforce` (`ctx.workforce`, `tool-workforce` with drafting operations only). An `org-profile` bundle composes them after `orsus-base`.

## Alternatives considered

**One global orchestrator.** A single coordinator for all work is simple to reason about but becomes a throughput and context bottleneck and a single point of failure, and the Anthropic research system shows multi-agent gains mainly for parallel breadth. Circles with local coordinators and a shared task board keep coordination near the work.

**Free peer messaging with prompt rules.** Relying on instructions to prevent loops matches Grok Bot's documented behavior and leaves cost unbounded. Hop counts, budgets, and loop detection enforce limits outside the model.

**Fixed rosters.** A static team (as in MetaGPT or ChatDev) cannot respond to new projects or idle roles. OneManCompany and TheBotCompany show hiring, reassignment, and retirement driven by demand; this proposal adopts that with human approval at the points that create cost or authority.

**Deleting retired agents.** Deletion would reclaim storage but breaks audit, loses the ability to rehire, and violates the rule that committed Session generations are never deleted. Logical archiving keeps history and revokes authority.

## Acceptance criteria

- Three circles with eight residents complete one cross-circle project in which every task has one owner at a time and every completed task has acceptance evidence from a different member.
- The asynchronous stand-up runs for ten consecutive working days without human prompts.
- Every injected bus loop is frozen before it exceeds the hop limit or thread budget.
- One real requisition goes through approval, assembly, probation, and activation, and one real resident goes through offboarding and archiving; after archiving, the resident holds no credentials or grants, its Session generations are byte-identical, and rehiring restores its memory.
- A tripped budget breaker stops new admissions for its account and no other account.

## Risks

- Coordination overhead can exceed its value on small tasks. Squads inside one activation remain the default for single tasks; the organization layer is for standing and cross-circle work.
- Responsibility can diffuse when several residents can see the same task. Single ownership through compare-and-set and escalation of unclaimed calls for proposals limit this.
- Scorecards can reward easy work. Cost per accepted task and human review at the monthly objective review offset this, and scorecards inform rather than trigger offboarding automatically.
- Hiring automation can grow cost. Headcount caps, weekly hiring limits, and per-circle budgets are configuration, and every standing hire needs a human.
