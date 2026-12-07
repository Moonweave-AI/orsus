---
kind: upgrade-guide
description: "Resident storage moves to version 4, new and restored residents are active, the charter role is optional, and a duty pause refuses thread opens."
---

# Resident agents lose the probation start state and gain plugin permissions

English | [中文](guide.zh.md)

## Change

- The `resident` storage domain moves from version 3 to 4. The first load upgrades JSON and SQLite stores atomically; earlier builds cannot open the result. `probation` and `dormant` residents become `active`, except those with an admission freeze or offboarding fence. Freeze tables and version 2 or 3 charter revisions are unchanged.
- `ctx.residents.provision` no longer accepts `state` and creates `active` residents. `reactivate` returns `active` after the same approval check. Workforce probation remains recorded on the Workforce record.
- `Charter.role` and `ResidentIdentityFields.roleTitle` are optional, and identity fields can carry `roleTitles`. A resident without a role renders `Roles: []`.
- `AgentCapabilityConfig.pluginPermissions` is new. A stored selection without it means `read` for every plugin; with it, a plugin it omits is unavailable. Keys must name a selected module or `mcp:<server>`. Autonomy [enforces these levels](../resident-plugin-permissions/guide.md).
- An empty `skills` list still admits no skill, unless `pluginPermissions` names `@moonweaveai/cantilune-tool-skill`; then it admits every visible skill.
- Pausing a resident, or the whole deployment, through Duty now also makes `openThread` and daily triage fail with `ResidentAdmissionDenied`, including for existing threads. This covers direct messages and agent-to-agent delivery. Open turns and memory extraction continue. Bus delivery to a paused agent throws `delivery-failed`. While Duty loads, every thread open is refused; before Duty starts loading, pauses are not checked.
- When Workforce is mounted, it can refuse a resident whose resident record is `active`, including migrated residents whose probation failed or was ended; their resident record is not archived. The [admission table](../../../../packages/experimental/workforce/README.md#understand-the-implementation) lists the refused states.
- `ResidentService` adds `rename`, `registerThreadAdmissionPrecondition`, `registerRoleTitles`, and `roleTitles`; `WorkforceService` adds `assembling`.

## Migration

1. Back up the storage backend that holds the `resident` domain if you may need to run the earlier release again.
2. Remove `state` from `provision` requests. Treat `charter.role` and `roleTitle` as optional.
3. If you implement `ResidentService`, add the four new methods.
4. To let a charter with an empty `skills` list load skills, amend it with an approved `pluginPermissions` entry for `@moonweaveai/cantilune-tool-skill` and keep that module in `plugins`.
5. Resume paused residents before opening their threads.
6. Start the new release and confirm that `ctx.residents.list()` returns your residents and that only residents with a pending freeze or fence still report `probation` or `dormant`. Releasing the last freeze or fence makes them `active`.
