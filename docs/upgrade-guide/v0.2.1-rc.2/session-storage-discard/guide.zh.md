---
kind: upgrade-guide
description: "SessionPersistence 新增抽象方法 discard，session Remote 新增 storageUsage 与 prune。"
---

# 已存储的 Session 可以删除和清理

[English](guide.md) | 中文

## 变更

`SessionPersistence` 新增抽象方法 `discard(id, options?)`。它删除一个已存储的 Session 及其所有格式代，调用期间获取写所有权；写入方持有该 Session 时抛出 `SessionAlreadyOwnedError`；id 不存在时返回 `false`。JSONL 后端会删除该 Session 目录。

`session` Remote 命名空间新增 `storageUsage` 和 `prune`。`prune` 以整条谱系（根 Session 及其子智能体 Session）为单位，选出最近活动早于 `olderThanDays` 的谱系；活动、运行、固定、不可见和待迁移的 Session 不会被选中。`dryRun: false` 时才会删除，需要预览所得的 `expectedSessions`，且只接受不受端点限制的所有者 Peer。聊天插件新增 `spaceChat.agentStepPollMs` 设置（默认 4000，最小 1000）。设置 → 通用新增 **Session 存储** 行，提供预览和确认。

## 迁移

1. 为本仓库之外的每个 `SessionPersistence` 子类添加 `discard`，并实现上述所有权拒绝。
2. 在列出 `session` 端点的 Client 允许列表中加入 `session/storageUsage` 和 `session/prune`；非所有者 Peer 可以预览但不能删除。
3. 重新构建 Client bundle，新的行才会出现。已存储的数据无需转换。
