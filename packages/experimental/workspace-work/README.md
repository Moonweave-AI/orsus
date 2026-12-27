---
description: "Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks with the lab actions on them."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-work

English | [中文](README.zh.md)

## Summary

The work area registers the `project`, `task`, `milestone`, `view`, and `block` entity kinds and their actions with the workspace domain. The Projects and Calendar pages read these kinds through the `workspace` Remote, and a member and an agent run the same actions under their own principal. Every action keeps the design lab's name and inputs, writes one activity row, and stores the inverse that undoes it.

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

Each task or project run keeps its own record. An automatic launch can continue a prior Host-created Session only for the same Space, initiator, agent, project, task and workspace location. An explicit Session link does not become the default for later runs.

Mount the package after `ctx.workspaceDomain` and `ctx.storageDomain`. The organization profile mounts it.

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-work'
```

| Field | Default | Meaning |
|---|---|---|
| `plannedRunCheckSeconds` | `20` | Seconds between two looks for planned agent runs whose time has come. |
| `plannedRunLateMinutes` | `30` | Minutes after its planned time during which a run still starts, for example after the computer woke up. |

### Kinds and actions

| Kind | Actions | Authority |
|---|---|---|
| `project` | `createProject`, `renameProject`, `updateProject`, `archiveProject`, `deleteProject`, `restoreProject`, `purgeProject` | routine; `purgeProject` sensitive |
| `task` | `createTask`, `updateTask`, `moveTask`, `deleteTask`, `restoreTask`, `cancelTask`, `archiveTask`, `orderTasks`, `mergeTasks`, `purgeTask` | routine; `purgeTask` sensitive |
| `milestone` | `createMilestone`, `updateMilestone`, `deleteMilestone` | routine |
| `view` | `createView`, `renameView`, `updateView`, `deleteView` | routine |
| `block` | `createBlock`, `updateBlock`, `deleteBlock` | routine |

Inputs carry neither the actor, which the Host takes from the transport, nor `force`, which is an option of `workspace/act`. Names are plain strings; the client localizes copy. Day fields count whole UTC days since 1970-01-01, and a block's `from` and `to` are hours of its day.

Agent calls to `createSchedule` and `createAutomation` save disabled rules even when the tool acts for a human member. The bridge forwards `byAgent` on edits, toggles, deletion and manual runs. A member must activate the rule and pause it before an agent edits it. The bridge uses `onDraftChange` to refresh the affected Space when Session tools save or remove a disabled rule or move it between the schedule and event lists.

`createSchedule` and `updateSchedule` read `every` in Chinese or English: daily, weekdays, named weekdays, or a day of the month (each with an optional `HH:MM`, 09:00 when absent), an interval in minutes or hours, or a five-field cron expression. Clock times use the zone or UTC offset stated in `triggerSpec` (an offset of 0 is UTC), else the `timeZone` the editor sends, else `scheduleTimeZone` of the automations engine (the Host system zone by default). Other text is refused with `automation.invalid`. For an agent action generated from an owner and instruction, `automationTokenBudget` defaults to 65,536 input and output tokens per activation. An explicit action supplies its own limits.

Schedule and automation changes use the rule revision and the engine’s committed run counter. The list, detail view and change stream use the same revision even after the newest 20 runs fill the history page. Engines without a counter track run changes only while attached.

`deleteProject` and `deleteTask` report planned calendar blocks as `in-use` bindings. With `force` they cascade: a deleted project trashes its tasks (`trashedWith`), cancels its blocks (`canceledWith`), and trashes its milestones, and `restoreProject` brings back exactly those. A deleted task detaches its blocks and leaves the `blockedBy` lists of other tasks. An agent that forces a delete asks a member first, as the workspace domain does for every action with bindings.

A task counts as blocked when it carries the `blocked` mark and is neither done nor canceled. Adding a blocker link or reopening a blocker sets the mark while a blocker is open, closing the last open blocker clears it, and a link recorded with `blocked: false` does not count.

A planned `block` of kind `run` starts by itself at its time, as the member who planned it (`by`). `startRun` with `block` starts it at once, and an entry that already has a run is refused with `run.already-started`. The started entry takes the true times of its run; an occurrence of a repeating entry becomes an entry of its own whose `plan` names the repeating one. Each occurrence is tried once. A run that could not start, or whose time passed more than `plannedRunLateMinutes` ago, stays on the calendar for a manual start and is reported in the planner's Inbox.

`orderTasks` stores the order in which an agent takes its waiting tasks (`queueRank`); the Agent cluster queue and the agents read the same order.

Task keys such as `CAN-142` come from a per-Space counter and are never reissued. `createTask` accepts an explicit key for seeding, and the counter moves past it.

`createProject` and `createTask` stamp `createdAt`, strictly increasing within a Space, so clients can list projects and tasks in creation order. When a Session turn settles a run, the run stores a `result` read from that turn: the last assistant text, the changed files from `workspaceChanges` with their line counts, the files the turn presented, and the latest test run. A field the Host did not record is absent. `updateRun` records the `acceptance` basis a member gives, and `startRun` sends an optional `note` with the task prompt. A run started with a `note` is settled only by the turn that receives that message; it stops if the message is dropped or its agent ends first, and runs again if the message is read later.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/schema.ts`](src/schema.ts) | Row schemas and the `workspace_work` storage domain |
| [`src/automations.ts`](src/automations.ts), [`src/cadence.ts`](src/cadence.ts) | Schedule and automation bridge to `ctx.automations`, and the schedule text parser |
| [`src/kernel.ts`](src/kernel.ts) | Kind adapters, the checked multi-row write, row access |
| [`src/projects.ts`](src/projects.ts), [`src/tasks.ts`](src/tasks.ts), [`src/planning.ts`](src/planning.ts) | Kinds and actions |

Every action plans from the rows it read, then writes all rows it changes in one storage transaction that first checks each row still has the planned revision. A concurrent write turns into an `invalid` result with `work.changed`, never a lost update. Each written row's revision rises by one, and a removal reports the next revision, so the workspace domain's undo check can tell later writes apart.

Undo is the inverse action stored with the activity row. An update stores a patch with the previous values, a create stores the matching purge, and a delete stores the create with a revision past the removal. A task delete restores the task but not the block and dependency links it detached, and `mergeTasks` has no undo.

Storage is the `workspace_work` storage domain, version 2, with the tables `project`, `task`, `milestone`, `view`, `block`, `rule_meta`, and `counter`. `rule_meta` keeps what an engine rule does not hold: the chosen owner and instruction and the written schedule or event text.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — registries, authority, activity, undo, and the Remote.
- [Client workspace store](../client-workspace-store/README.md) — the browser cache that reads these kinds.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Space and agent tools that read work entities; the work area adds no model input.

#### KV Cache effect

Independent; the package contributes nothing to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Space pages.** Projects and tasks live in the work tables, not in Space pages, so the Space task state machine, runs, and acceptance do not apply to them yet. An adapter to the Space task records is deferred.
- **Missing bindings.** Runs, sessions, schedules, and automations are not reported as bindings, and the delete cascades do not stop them, because their owners register no work binding provider yet.
- **Labels.** Labels are the workspace domain's `label` kind. Merging, recoloring, and removing a label from tasks and saved views are deferred.
- **Members.** Lead, members, and assignees are not checked against the people kind.
- **Time zones.** Days are calendar-day numbers without a zone, and a planned run starts in the time zone of the Host. A per-Space time zone for the calendar is deferred.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
