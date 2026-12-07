---
kind: upgrade-guide
description: "The goalsPage Remote namespace and GoalsController are removed; goals are the goal kind of the workspace domain."
---

# Goals move to the `goal` workspace kind

English | [中文](guide.zh.md)

## Change

The `goalsPage` Remote namespace (`getTree`, `createObjective`, `updateObjective`, `removeObjective`, `setArchived`, `addKeyResult`, `removeKeyResult`, `moveKeyResult`, `checkIn`, `postCheckIn`), the `GoalsController` export, the `ctx.goalsPage` service, and the Goals view types of `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards` are removed. The package exports `GoalsDomain`, `ctx.goalsDomain`, and the `goal` entity and action input types instead. The `workspace` Remote serves the kind and runs `createGoal`, `updateGoal`, `archiveGoal`, `deleteGoal`, `restoreGoal`, `purgeGoal`, `linkProject`, `createKeyResult`, `updateKeyResult`, `deleteKeyResult`, `moveKeyResult`, `checkIn`, `publishCheckIn`, `discardCheckIn`, and `deleteCheckIn`. The `workspace-domain` plugin is now required beside the Goals plugin.

Deleting a goal moves it to the trash (`trashedAt`) instead of removing it. The objective record gains optional `createdBy` and `trashedAt`; no stored data is converted.

## Migration

1. Mount `@moonweaveai/cantilune-experimental-workspace-domain` before the Goals plugin.
2. Replace `remote.goalsPage.*` calls with `remote.workspace.act({ name, input })` and `remote.workspace.query({ kind: 'goal' })`.
3. Replace `GoalsController` and `ctx.goalsPage` with `GoalsDomain` and `ctx.goalsDomain`.
4. Confirm that the Goals page lists goals and that `purgeGoal` removes a trashed goal.
