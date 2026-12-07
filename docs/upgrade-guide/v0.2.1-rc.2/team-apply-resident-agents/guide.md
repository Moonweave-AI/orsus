---
kind: upgrade-guide
description: canti_team_apply create now creates a resident agent through the agent lifecycle instead of a Space agent record, and a new canti_activity_undo tool and teams undoActivity Remote undo recorded operations.
---

# Team creation creates resident agents

English | [中文](guide.zh.md)

## Change

`canti_team_apply` with `action: 'create'` now creates a resident agent through the agent lifecycle, with the persona page, charter approval, and budget of an agent created in the organization. The Space lists it as a directory agent; no Space `AgentRecord` is written. The call fails with `forbidden` before reserving its `requestId` when the profile controller is not loaded. The result carries `id`, `pageId`, `revision`, `modelId`, `status`, and `mayOwnTasks`, not the old roster fields. The profile's `toolPreset` selects the `careful` (`read-only`) or `balanced` (all others) permission preset; `duty` and `instructions` become the system prompt.

Existing Space agent records stay readable and keep replaying their stored receipts. Agent operations through `canti_*` tools now write one activity row each. `canti_activity_undo` and the `teams.undoActivity` Remote reverse an undoable row.

## Migration

1. Load `@moonweaveai/cantilune-experimental-resident-profile-controller` in every profile that lets agents create team members. Shipped profiles that include the organization already load it.
2. Read the created agent's identity from `id`; call `canti_team_query` for its model and permissions instead of the old create result.
3. Replace scripts that read `AgentRecord` fields of newly created members with `residentProfile.getProfile`.
4. Confirm by running `canti_team_apply` and checking that `canti_team_query` lists the agent with `kind: 'ai'`, and that the activity log shows a `canti_team_apply.create` row.
