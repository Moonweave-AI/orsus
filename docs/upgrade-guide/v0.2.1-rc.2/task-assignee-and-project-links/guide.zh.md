---
kind: upgrade-guide
description: "规划时间块更新要求提供读取到的修订号，新增的项目团队与目标关联必须可验证，任务约定保存拒绝非所有者的 Remote 调用。"
---

# 任务受派人、项目关联与规划修订号

[English](guide.md) | 中文

## 变更

- `planner/updateBlock` 要求提供 `expectedRevision`。每个规划时间块带有正整数 `revision`；修订号不一致时不写入任何内容，返回 `planner/block-conflict`，其详情以 `current` 给出已存时间块。此前后一次写入会覆盖先前的写入。较早保存的时间块按修订号 1 读取。
- 新增的项目 `teamId` 或目标 ID 仅在已挂载的组织或目标服务认识它时保存。`applyProject` 返回 `space-project-link/unknown`，所属服务未挂载时返回 `space-project-link/unverifiable`。此前任何符合长度限制的 ID 都会保存。已存关联保持不变，也不重新检查。
- `space/saveTask` 拒绝非所有者的 Remote 调用，并将空间的本地所有者记录为该变更的操作人。
- `space/assignTask` 是新增的 Remote 方法，用于在人员与 AI 成员之间更改任务受派人。

## 迁移

1. `planner/updateBlock` 的 Remote 客户端将所编辑时间块的 `revision` 作为 `expectedRevision` 发送。收到 `planner/block-conflict` 时保留用户输入、显示 `current`，仅在用户选择覆盖后以 `current.revision` 重新发送。
2. 需要设置项目团队或目标关联的组合，应挂载提供 `ctx.org` 与 `ctx.objectives` 的插件。
3. 以非所有者成员身份调用 `space/saveTask` 的客户端，改由所有者会话执行该变更。
4. 已存数据无需转换。

确认方法：在两个窗口中编辑同一规划时间块，第二次保存会报告冲突并保留已输入的字段。
