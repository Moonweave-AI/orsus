---
kind: upgrade-guide
description: "Planner block updates require the revision that was read, new project team and objective links must be verifiable, and task agreement saves refuse non-owner Remote callers."
---

# Task assignees, project links, and Planner revisions

English | [中文](guide.zh.md)

## Change

- `planner/updateBlock` requires `expectedRevision`. Every Planner block carries a positive `revision`; a mismatch writes nothing and fails with `planner/block-conflict`, whose details hold the stored block as `current`. Previously the last write replaced earlier ones. Blocks stored earlier read as revision 1.
- A newly added project `teamId` or objective id is stored only when the mounted organization or objectives service knows it. `applyProject` fails with `space-project-link/unknown`, or with `space-project-link/unverifiable` when that service is not mounted. Previously any bounded id was stored. Links already stored are kept and not rechecked.
- `space/saveTask` refuses non-owner Remote callers and records the space's local owner as the actor of the change.
- `space/assignTask` is a new Remote method that changes a task assignee between people and AI members.

## Migration

1. Remote clients of `planner/updateBlock` send the `revision` of the block they edited as `expectedRevision`. On `planner/block-conflict`, keep the user's input, show `current`, and resend with `current.revision` only after the user chooses to overwrite.
2. A composition that sets project team or objective links mounts the plugins that provide `ctx.org` and `ctx.objectives`.
3. A client that called `space/saveTask` as a signed-in member who is not the owner makes that change from the owner's session.
4. No stored data needs conversion.

Confirm by editing one Planner block in two windows: the second save reports the conflict and keeps its typed fields.
