---
kind: upgrade-guide
description: "记忆召回超过 memoryRecallBudgetMs 时，职责回合现在不带召回的记忆直接开始。"
---

# 设置回合等待记忆的时间

[English](guide.md) | 中文

## 变更

过去，常驻智能体的回合等待记忆召回时没有单独的时限。现在召回在 `memoryRecallBudgetMs`（默认 15000，最小 100）后取消，回合不带召回的记忆开始，会话记录一条说明此事的 `memory-recall` 消息。准入结果和轮次条目带有 `withoutMemory: true`。

## 迁移

1. 记忆引擎较慢时，在 `@moonweaveai/orsus-experimental-duty` 的 `config` 中调大 `memoryRecallBudgetMs`。
2. 查看会话日志进行验证：没有消息说明记忆未及时响应。
