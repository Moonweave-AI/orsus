---
kind: upgrade-guide
description: "ReplyRuntime.openSession 以明确选择 Session 目录的对象替换位置参数。"
---

# 明确选择回复与任务 Session 目录

[English](guide.md) | 中文

## 变更

自定义 `ReplyRuntime` 实现及调用方必须将 `openSession(mountWorkspaceId, existingSessionId)` 替换为 `openSession({ mountWorkspaceId, existingSessionId, unmountedCwd })`。普通对话分派的新执行 Session 在没有挂载时继承该对话的不可变目录。明确选择的挂载优先；复用 Session 保留其不可变目录。其他新 Session 在 `unmountedCwd` 为 null 时使用 Host 默认目录。逻辑项目标识不授予文件系统访问权，当前权限预设及沙箱规则仍然有效。

## 迁移

1. 将使用[回复运行时](../../../../packages/api/space-controller/src/reply.ts)的自定义实现及调用更新为对象参数。将可信发起 Session 的目录作为 `unmountedCwd`，或明确传入 `null` 使用 Host 默认目录；切勿从模型文本或逻辑项目标识推导目录。
2. 保留挂载优先规则及复用 Session 的目录。复用挂载 Session 时继续检查规范目录。
3. 验证新的无挂载执行 Session 使用发起对话的目录、明确挂载使用所选工作区，且复用不改变既有目录。既有 Session 日志及工作空间数据无需迁移。
