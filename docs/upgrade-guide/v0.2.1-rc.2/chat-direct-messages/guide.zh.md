---
kind: upgrade-guide
description: "人发的私信现在无需提及即可到达对方智能体，聊天页每对成员一个会话。"
---

# 私信无需提及即可到达智能体

[English](guide.md) | 中文

## 变更

人在与智能体的私信中发的消息，现在无需提及即以该智能体为目标，并走与提及相同的准入检查。挂载 duties 时，只有当智能体某个带 `chat` 触发器的 `respond` 职责覆盖该会话，它才会收到；否则结果为 `skipped`，原因是 `no-route`。投递结果还可能以 `unavailable` 记为 `skipped`。

`ctx.spaceChat` 新增 `openDirect` 和 `directs`；`SpaceChatService` 的其他实现必须提供两者。通过 `chatPage/createChannel` 请求 `dm` 频道时，返回这对成员的当前会话，而不再新建。已有的重复会话会保留，最新消息所在的会话为当前会话。`chatPage` 新增 `openDirect` 和 `workContext`，频道列表新增 `contacts` 且每个会话带 `kind`，聊天插件新增 `workContextMessages` 和 `workContextMaxChars`。

## 迁移

若要让挂载 duties 的智能体回复私信，请给它一个带 `chat` 触发器、覆盖该私信的 `respond` 职责。客户端允许列表需加入 `chatPage/openDirect` 和 `chatPage/workContext`。已存数据无需转换。
