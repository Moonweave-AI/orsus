# Agent Note: Space as an all-in-one work platform

Status: proposed

English | [中文](2026-11-08-space-all-in-one-work-platform.zh.md)

## Problem

[Space](../../../../packages/workspace/space/README.md) already stores pages, revisions, comments, grants, AI members, database pages with saved views, property automations, button triggers, task runs, and acceptance evidence. The [Space client](../../../../packages/client/ui-space/README.md) shows a project workbench, teams, task execution, independent AI review, verification history, a database table, a project timeline, and a project graph. Work that teams expect from an all-in-one platform such as ClickUp still happens elsewhere: there is no list, board, calendar, Gantt, or workload view, no home or inbox, no chat channel, no goals, no dashboards, no forms, and no command palette.

[Resident agents](../architecture/2026-11-08-resident-agents-and-duty-admission.md) and the [agent organization](../architecture/2026-11-08-agent-organization-and-workforce.md) add new objects that humans must see and act on: approvals, drafts, requisitions, scorecards, bus hand-offs, and budget state. If those appear only in Session transcripts, humans cannot supervise the organization. If they appear in a separate product, people and agents work in different places. ClickUp's 2026 product shows the target: one hierarchy, many views over the same tasks, Home with inbox and chat, Planner, Goals, Dashboards, Automations, and Super Agents that can be mentioned, assigned, messaged, and scheduled.

## Proposal

Extend Space into the shared work surface for humans and resident agents. Keep Space's page model; add view kinds, field types, surfaces, and an automation engine as separate plugins.

### Hierarchy

ClickUp's hierarchy maps onto existing Space objects. A workspace is the existing workspace entity, a space is a Space, a folder is an ordinary page used as a container, a list is a database page with a task schema preset, a task is a record page, and a subtask is a child record. A task appears in several lists through relation properties; it has one physical parent page. Project-graph phases, milestones, and dependencies stay in the project graph and are shown by views.

### Members

Every person-valued field uses `MemberRef`, which names either a human principal or a resident. Assignees, collaborators, reviewers, watchers, chat members, form handlers, and dashboard card authors therefore accept humans and agents with the same filtering, grouping, workload, and notification logic. Assigning a task to a resident does not start execution; the existing confirmation before execution remains.

### Views

Saved views gain the kinds `list`, `board`, `gantt`, `calendar`, `workload`, `form`, and `activity` beside the existing `table`. The Host validates each kind's configuration; a client plugin registers the renderer for each kind through `ui-slots`. The view kind union is merge-extensible. The database page hands a view to the renderer slot whenever a renderer is registered for its kind; an existing kind without one keeps the page's own drawing from the flat view fields, and any other kind shows that the view is unavailable, points to the Plugins page, and does not alter the saved configuration. Board and Gantt views remain responsive at 2,000 records, and that target is added to `benchmarks/`.

```ts ignore-check
type PropertyRef = string
type CapacitySource = { readonly kind: 'fixed'; readonly hoursPerWeek: number } | { readonly kind: 'property'; readonly property: PropertyRef }
type MemberFilter = { readonly kind: 'all' } | { readonly kind: 'humans' } | { readonly kind: 'agents' } | { readonly kind: 'selected'; readonly memberIds: readonly string[] }
type AutomationRef = string
type ActivityKind = string

type SavedViewConfig =
  | { readonly kind: 'table'; readonly columns: readonly PropertyRef[]; readonly sort: readonly SortSpec[]; readonly filter: FilterSpec; readonly groupBy?: PropertyRef }
  | { readonly kind: 'list'; readonly groupBy: PropertyRef; readonly columns: readonly PropertyRef[]; readonly expandSubtasks: boolean; readonly filter: FilterSpec }
  | { readonly kind: 'board'; readonly columnBy: PropertyRef; readonly swimlaneBy?: PropertyRef; readonly wipLimits: Readonly<Record<string, number>>; readonly filter: FilterSpec }
  | { readonly kind: 'gantt'; readonly start: PropertyRef; readonly due: PropertyRef; readonly dependencies: 'project-graph' | PropertyRef }
  | { readonly kind: 'calendar'; readonly date: PropertyRef | readonly [PropertyRef, PropertyRef]; readonly colorBy?: PropertyRef; readonly includeRituals: boolean }
  | { readonly kind: 'workload'; readonly capacity: CapacitySource; readonly window: 'week' | 'month'; readonly members: MemberFilter }
  | { readonly kind: 'form'; readonly fields: readonly PropertyRef[]; readonly submitter: 'members' | 'guests' | 'public-link'; readonly onSubmit: readonly AutomationRef[] }
  | { readonly kind: 'activity'; readonly actions: readonly ActivityKind[]; readonly actors: MemberFilter }
```

`PropertyRef` is a property definition id of the view's database or a `$`-prefixed system field such as `$status`. `CapacitySource` reads a member's weekly capacity as a fixed number of hours, greater than 0 and at most 168, or from a property. `MemberFilter` selects all members, only humans, only agents, or the listed member ids. `AutomationRef` is the id of an automation that a form submission runs; `ctx.automations` resolves it. `ActivityKind` is an audit action name, and an empty `actions` list includes every action. `gantt.dependencies` is the literal `'project-graph'`, which reads dependencies from the project graph, or a relation property that carries them. `calendar.date` is one date property, or a `[start, end]` pair of date properties for a span. Board WIP limits are positive integers. `gantt`, `workload`, and `activity` require a configuration; `table`, `list`, `board`, `calendar`, and `form` also accept none and keep the flat view fields.

### Fields

Property definitions add member (single and multiple), status with a per-list workflow, priority, date range, estimate, agent cost estimate, currency, progress rolled up from subtasks, relation, rollup, formula, rating, autonomy level, and agent-filled fields. A status that means accepted can be set only by acceptance evidence. An agent-filled field is an automation whose output value records the resident and the source it used. A task's autonomy level may lower but never raise the assignee's charter limit.

### Automations

`ctx.automations` merges Space property automations and button triggers with duty triggers into one engine of triggers, conditions, and actions. Triggers are record creation, status or field change, due time, comment, mention, chat message, form submission, signal, and webhook. Data actions run in the existing Space serialized queues. Agent actions are delivered to `ctx.duties` and pass the same triage, admission, budget, and autonomy checks as any other duty trigger. External actions through MCP or HTTP pass the autonomy check and become inbox approvals when required. Automations keep their authorizing principal and recheck that principal's current access at dispatch, as property automations do today.

### Surfaces

- **Home** shows the human's due tasks, pending acceptances, meetings, the chief-of-staff brief, and what residents are doing now with heartbeat state and daily budget.
- **Inbox** (`ctx.humanInbox`) holds approvals, drafts, requisitions, re-plan proposals, mentions, assignments, reminders, briefs, and watchdog alerts in Primary, Other, Later, and Cleared sections. Each item shows its basis: the trigger, triage reason, recalled facts, and output difference.
- **Planner** shows human calendars with time blocks and resident capacity lanes.
- **Chat** (`ctx.spaceChat`) stores channels on spaces, lists, and projects, plus direct and group messages, in its own storage domain. A message delivered to a resident becomes a `user/message` with source kind `chat`. Bus envelopes inside a circle are projected into the circle's channel as structured cards for hand-offs, calls for proposals, bids, escalations, and decisions; the bus remains the source, and human actions on a card are written back to the bus. Any message can become a task.
- **Goals** (`ctx.objectives`) form a tree of north star, objectives, key results, and contributing projects. Key results use number, true or false, currency, or task-completion targets and may bind to a view aggregate or external query for automatic updates.
- **Dashboards** are a page type whose cards are stored with the page revision: metrics and charts over view aggregates, task lists, burndown, workload, workforce overview, signal radar, agent-written summary cards refreshed by a routine duty, and embedded pages. Card queries are read-only Host aggregates that recheck the viewer's access.
- **Command palette** opens with ⌘K for navigation, creation, commands, and search across pages, tasks, chat, Sessions, and information-source items. A question is answered by a read-only knowledge resident with citations, limited to the asker's access.
- **App center** manages MCP servers, webhook rules, A2A agent cards, information sources, and message connectors, and declares which residents may use each connection. Two-way sync with an external project tool names the owning side per field.

All surfaces route copy through typed locale dictionaries and `t`, pass `verify-client-ui-i18n`, and record a browser GIF for each product-visible change.

### Packaging

Host changes extend `workspace/space`, `workspace/project-graph`, and `api/space-controller`, and add the experimental packages `automations`, `space-chat`, `human-inbox`, and `objectives`. Client plugins are `client-ui-space-views`, `client-ui-resident`, `client-ui-home-inbox`, `client-ui-space-chat`, `client-ui-org`, `client-ui-goals-dashboards`, and `client-ui-command-palette`. Delivery follows four client phases: list, board, and resident profile; home, inbox, and command palette; chat, organization chart, Gantt, calendar, and workload; goals, dashboards, automation editor, and forms.

The resident profile uses the experimental `resident-profile-controller` in the organization profile. The controller resolves the human principal from the authenticated product session and checks current access to the resident’s persona page before reading the profile, threads, or facts. Correcting a fact and drafting a charter revision require write access. Fact correction is restricted to facts belonging to that resident and records the authenticated human. Charter edits remain durable drafts in P1 and enter the human inbox in P2.

## Alternatives considered

**Integrate ClickUp instead of building views.** Syncing with ClickUp through MCP gives a mature interface quickly, but residents' approvals, memory, budgets, and bus traffic would live outside the system that enforces them, and every action would cross a vendor API. The app center keeps external tools as optional sync targets while Space stays the record.

**A separate task model beside pages.** A dedicated task table would make list queries simpler but would duplicate revisions, comments, grants, and acceptance evidence that Space pages already own. Database pages with a task schema reuse them.

**Hard-coded view components in `ui-space`.** One package with every view is faster to start but couples release and review of unrelated views and prevents profiles from omitting heavy views. Registered renderers per kind keep each view removable.

**Separate agent and human assignee fields.** Distinct fields would make agent-specific behavior explicit but force every filter, grouping, workload, and notification rule to handle two cases. `MemberRef` keeps one rule set; autonomy and budget differences stay in the resident's charter.

## Acceptance criteria

- One list shows the same tasks in list, board, Gantt, calendar, and workload views; edits in any view appear in the others without reload.
- A task assigned to a resident from the board waits for confirmation before execution, and an automation that asks a resident to act produces an admission ledger entry.
- An inbox approval shows trigger, triage reason, recalled facts, and output difference, and approving or rejecting it is written to the audit log.
- A bus hand-off inside a circle appears as a card in the circle's channel, and reassigning from the card changes the bus thread and the task owner.
- A key result bound to a view aggregate updates when matching records change.
- Board and Gantt views stay responsive with 2,000 records in the benchmark.
- `verify-client-ui-i18n` passes for every new client plugin, and each product-visible change has a recorded GIF.

## Risks

- The interface scope is large. View kinds and surfaces ship as separate plugins in four phases, and each phase delivers only the views its acceptance criteria need.
- Chat can duplicate bus traffic and confuse which record is authoritative. The bus stays the source and the channel is a projection that writes back only through bus operations.
- Agent-written dashboard cards and fields can look authoritative. Each shows its author, generation time, and sources.
- Two-way sync with external tools can produce conflicting edits. Per-field owning sides and conflict records make the outcome explicit; sync stays optional.
