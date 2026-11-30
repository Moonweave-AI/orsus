---
kind: upgrade-guide
description: "The org `role` storage domain moves to version 2 so roles can be deleted, restored, and moved, and earlier builds cannot open the result."
---

# Organization roles can be deleted, restored, and moved

English | [中文](guide.zh.md)

## Change

- The `role` storage domain of the organization registry moves from version 1 to 2. The first load upgrades the store; earlier builds cannot open the result. Version 2 adds the optional `deletedAt` field to a stored role, and no existing role changes.
- `OrgService` adds `deleteRole`, `restoreRole`, and `moveRole`. A deleted role keeps its assignment history and disappears from `role` and `roles`, which take `includeDeleted` to read it. `assign` and the other calls that name a role refuse a deleted one with `OrgRoleNotFound`.
- `deleteRole` refuses a held role and the coordinator role of a circle; `moveRole` refuses the coordinator role and an archived circle.

## Migration

1. Back up the storage backend that holds the `role` domain if you may need to run the earlier release again.
2. If you implement `OrgService`, add the three methods and the `includeDeleted` parameters.
3. Start the new release and confirm that `ctx.org.roles(circleId)` lists the roles you had.
