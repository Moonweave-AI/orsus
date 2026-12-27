---
kind: upgrade-guide
description: "同时被点名的智能体现在同时工作；重启后未完成的回合等待 continueRound。"
---

# 同一轮中的智能体会同时工作

[English](guide.md) | 中文

## 变更

过去，对话中的智能体逐个发言。现在最多 `agentsAtOnce` 个（默认 3）同时工作；等待批准的智能体让出名额。`group` 实体的 `floorQueue` 新增 `round` 和带 `phase`、`reason` 的 `agents`，私信也有轮次，无人运行时没有 `speaking`。`stopChannelAgents` 接受 `resident` 只停止一个智能体。新的 `continueRound { conv, round, resident? }` 重新启动被中断、失败或停止的智能体，并以 `round.superseded` 或 `round.nothing-to-continue` 拒绝。重启后未完成的回合为 `interrupted`，不会自行重启。回合超过 `turnSilenceMs`（默认 180000）没有任何记录和输出，或工具运行时超过 `toolSilenceMs`（默认 1800000），会被取消并标记失败。

## 迁移

1. 要保持一次一个，在 `@moonweaveai/orsus-experimental-workspace-comms` 的 `config` 中设置 `agentsAtOnce: 1`。
2. 长时间没有输出的工作，在同处调大 `turnSilenceMs` 或 `toolSilenceMs`。
3. 读取 `floorQueue` 的程序：读取 `agents`，不要只读 `speaking`。
4. 在一条消息中点名两个智能体进行验证：两者都显示为运行中。
