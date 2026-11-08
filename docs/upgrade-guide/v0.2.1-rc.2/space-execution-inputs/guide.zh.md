---
kind: upgrade-guide
description: "工作空间执行现在要求明确的任务说明、所选输入和会话选择；保存视图要求操作主体。"
---

# 明确的工作空间任务输入与视图授权

[English](guide.md) | 中文

## 变更

工作空间 Remote 调用方必须向 `spaceController.prepareRecordRun` 提供 `instruction`、`inputPageIds` 和 `sessionId`。页面标题与正文不再隐式成为任务要求。`inputPageIds: []` 表示不选择来源材料；`sessionId: null` 表示创建新会话。已有会话必须属于同一人员和 AI 成员，且没有未结束的尝试。挂载执行时，其不可变目录必须解析为所选工作区的规范路径；不匹配现在会拒绝复用。确认预览包含所选输入修订身份与会话。`spaceController.saveView` 现在要求 `actorId`，并检查当前写入权限。

## 迁移

1. 用独立可编辑的任务要求字段替换从正文派生的任务说明。将所选页面 ID 放入 `inputPageIds`，包括上传文件、图片或已刷新的外部页面。选择片段时同时传入其页面和左闭右开的 `pinRanges`；块选区还需要 `blockId`。将选区捕获时的来源修订作为 `expectedRevisionId` 传入，使文本变化返回冲突，而非将旧偏移应用到新内容。
2. 通过 `taskSessions({ agentId, actorId })` 加载可用会话。发送选中的 `sessionId`，或用 `null` 创建新会话。已有会话目录与所选挂载不同时，选择新会话。重发已确认预览时保持这些字段不变；输入变化需要重新预览。
3. 每次 `saveView` 请求都传入操作人员的 `actorId`，不能替换为执行者或特权账号。
4. 验证空要求会被拒绝、预览后输入变化需要重新确认、所选空闲会话保持原身份、不同挂载目录会拒绝复用，以及没有写入权限的调用方不能保存视图。完整执行行为见[控制器参考](../../../../packages/api/space-controller/README.zh.md)。
