---
kind: upgrade-guide
description: "从记忆服务、MCP 事实历史和记忆页面中移除从未实现的记忆生命周期事件查询及其空列表。"
---

# 移除空的记忆生命周期日志

[English](guide.md) | 中文

## 变更

没有任何提供方记录记忆生命周期事件，因此相关列表始终为空。现已移除 `MemoryService.listLifecycleEvents`、`MemoryLifecycleEvent` 与 `MemoryLifecycleQuery` 类型，以及事实历史（含 MCP `history` 结果）和记忆页面响应中的 `lifecycleEvents` 字段。基于该日志的按客户端统计也一并移除：`MemoryService.getClientAccessAnalytics`、`MemoryClientAnalytics` 类型，以及记忆页面响应中的 `clientAnalytics` 字段。客户端的读写权限不变。

## 迁移

1. 删除对 `lifecycleEvents` 的读取和对 `listLifecycleEvents` 的调用。版本沿革使用事实历史的 `versions`，已遗忘的事实使用引擎的 `listDeletionReceipts`。
2. 覆盖了 `listLifecycleEvents` 或 `getClientAccessAnalytics` 的提供方删除这些方法。
