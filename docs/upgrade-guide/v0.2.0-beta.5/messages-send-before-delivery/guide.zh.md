---
kind: upgrade-guide
description: "sendMessage 现在在消息保存后立即返回，投递失败显示在对话轮次中而不是返回结果里。"
---

# 从轮次中读取投递失败

[English](guide.md) | 中文

## 变更

过去，`sendMessage` 和 `replyMessage` 可能等待规划、记忆召回和投递，并在结果中报告投递失败。现在它们保存消息后立即返回。无法启动的智能体是对话 `group` 实体 `floorQueue.agents` 中的一条 `failed`（原因 `start-failed`，文字在 `detail`）。两个操作接受 `requestId`（1 到 128 个字符）：用相同值重试不会再存一条消息。提及了人且超过 16 个智能体的消息以 `collab.too-many-agents` 拒绝。

## 迁移

1. 调用 `workspace/act` 的程序：不要把成功结果当作智能体已启动的证明。
2. 监视 `floorQueue.agents` 中的 `failed`、`stopped` 和 `interrupted`。
3. 发送 `requestId`，重试时复用。
4. 用同一 `requestId` 重复发送进行验证：对话中只有一条消息。
