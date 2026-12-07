---
description: "Work area of the workspace domain: projects, tasks, milestones, saved views, and calendar blocks with the lab actions on them."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workspace-work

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

Mount the package after `ctx.workspaceDomain` and `ctx.storageDomain`. The organization profile mounts it. It has no configuration fields.

```yaml
- name: '@moonweaveai/cantilune-experimental-workspace-work'
```

### Kinds and actions

| Kind | Actions | Authority |
|---|---|---|
| `project` | `createProject`, `renameProject`, `updateProject`, `archiveProject`, `deleteProject`, `restoreProject`, `purgeProject` | routine; `purgeProject` sensitive |
| `task` | `createTask`, `updateTask`, `moveTask`, `deleteTask`, `restoreTask`, `cancelTask`, `archiveTask`, `mergeTasks`, `purgeTask` | routine; `purgeTask` sensitive |
| `milestone` | `createMilestone`, `updateMilestone`, `deleteMilestone` | routine |
| `view` | `createView`, `renameView`, `updateView`, `deleteView` | routine |
| `block` | `createBlock`, `updateBlock`, `deleteBlock` | routine |

Inputs are the lab's inputs without the actor, which the Host takes from the transport, and without `force`, which is an option of `workspace/act`. Names are plain strings; the client localizes copy. Day fields count whole UTC days since 1970-01-01, and a block's `from` and `to` are hours of its day.

`deleteProject` and `deleteTask` report planned calendar blocks as `in-use` bindings. With `force` they cascade: a deleted project trashes its tasks (`trashedWith`), cancels its blocks (`canceledWith`), and trashes its milestones, and `restoreProject` brings back exactly those. A deleted task detaches its blocks and leaves the `blockedBy` lists of other tasks. An agent that forces a delete asks a member first, as the workspace domain does for every action with bindings.

Task keys such as `CAN-142` come from a per-Space counter and are never reissued. `createTask` accepts an explicit key for seeding, and the counter moves past it.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/schema.ts`](src/schema.ts) | Row schemas and the `workspace_work` storage domain |
| [`src/kernel.ts`](src/kernel.ts) | Kind adapters, the checked multi-row write, row access |
| [`src/projects.ts`](src/projects.ts), [`src/tasks.ts`](src/tasks.ts), [`src/planning.ts`](src/planning.ts) | Kinds and actions |

Every action plans from the rows it read, then writes all rows it changes in one storage transaction that first checks each row still has the planned revision. A concurrent write turns into an `invalid` result with `work.changed`, never a lost update. Each written row's revision rises by one, and a removal reports the next revision, so the workspace domain's undo check can tell later writes apart.

Undo is the inverse action stored with the activity row. An update stores a patch with the previous values, a create stores the matching purge, and a delete stores the create with a revision past the removal. A task delete restores the task but not the block and dependency links it detached, and `mergeTasks` has no undo.

Storage is the `workspace_work` storage domain, version 1, with the tables `project`, `task`, `milestone`, `view`, `block`, and `counter`.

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
- **Not registered.** `run`, `schedule`, `automation`, `comment`, and `attachment` actions, `startRun`, `stopRun`, `runNow`, and a generic `purge` are deferred to their owners.
- **Members.** Lead, members, and assignees are not checked against the people kind.
- **Time zones.** Days are UTC; a per-Space time zone for the calendar is deferred.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
