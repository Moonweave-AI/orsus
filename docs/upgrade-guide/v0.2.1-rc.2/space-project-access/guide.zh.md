---
kind: upgrade-guide
description: "工作空间项目列表和文件纳入操作要求明确的已授权操作人员。"
---

# 关联项目访问

[English](guide.md) | 中文

## 变更

工作空间 `project` 和 `adopt` Remote 请求现在必须传入 `actorId`。直接项目访问要求当前空间所有者或管理员身份，以及由本主机提供的活跃挂载。共享已纳入的页面不会授予相邻源文件的访问权限。仅关联或浏览项目无需纳入文件。

`saveProject` 现在将每次保存记录为 Data Tree 编辑，因此主机必须挂载 `@moonweaveai/cantilune-data-files`，其文件与历史预算同样生效。包含反斜杠或保留名称 `.cantilune-data-trash-` 的路径会被拒绝。无法完成或无法确认的保存可能返回 `space-project/save-failed`。

## 迁移

1. 向既有 `project` 和 `adopt` 请求传入实际操作人员的 `actorId`，不得代入高权限身份。
2. 使用 `browseProject({ spaceId, mountId, actorId, relativePath })` 获取目录直接条目；空路径表示挂载根。保留返回的截断状态。
3. 使用 `readProject` 打开文件，并将返回的 `digest` 与编辑草稿一起保存。调用 `saveProject` 时将其作为 `expectedDigest`；遇到 `space-project/conflict` 保留草稿。这些操作不创建工作空间页面。
4. 仅在明确创建单文件页面引用时保留 `adopt`。验证浏览不增加页面数量、移除成员后不能读取项目文件、过期保存不覆盖外部变更。[控制器参考](../../../../packages/api/space-controller/README.zh.md)说明内容限制和媒体支持。
5. 处理 `space-project/save-failed` 时保留草稿。`details.outcome: 'absent'` 表示文本未保存，应显示错误消息。`'unknown'` 应报告为未确认，并让用户在再次保存前检查文件及其历史。
