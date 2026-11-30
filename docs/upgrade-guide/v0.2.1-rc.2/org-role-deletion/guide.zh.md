---
kind: upgrade-guide
description: "组织 `role` 存储域升级到版本 2，使角色可以删除、恢复和移动，早期版本无法打开升级后的数据。"
---

# 组织角色可以删除、恢复和移动

[English](guide.md) | 中文

## 变更

- 组织注册表的 `role` 存储域从版本 1 升级到 2。首次加载时升级存储；早期版本无法打开升级后的数据。版本 2 为已存储的角色增加可选的 `deletedAt` 字段，现有角色不变。
- `OrgService` 新增 `deleteRole`、`restoreRole` 和 `moveRole`。已删除的角色保留任命历史，并从 `role` 和 `roles` 中消失，两者接受 `includeDeleted` 以读取它。`assign` 及其他指定角色的调用以 `OrgRoleNotFound` 拒绝已删除的角色。
- `deleteRole` 拒绝有人担任的角色和圈子的协调角色；`moveRole` 拒绝协调角色和已归档的圈子。

## 迁移

1. 如果可能需要重新运行早期版本，请先备份保存 `role` 存储域的存储后端。
2. 如果你实现了 `OrgService`，请添加这三个方法和 `includeDeleted` 参数。
3. 启动新版本，确认 `ctx.org.roles(circleId)` 列出了你原有的角色。
