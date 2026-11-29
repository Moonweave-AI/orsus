---
kind: upgrade-guide
description: "聊天群组可以退出、删除和恢复；消息可以编辑、删除、回应和置顶；移除成员会返回被取消的交接。"
---

# 聊天群组新增生命周期与消息操作

[English](guide.md) | 中文

## 变更

`SpaceChatService.removeMember` 现在返回 `{ channel, cancelled }` 而不是频道，并冻结涉及被移除成员的未完成交接。`groupLimits()` 新增 `groupRetentionDays`，聊天插件新增 `groupRetentionDays` 设置（1 到 365，默认 30）。群组的 `replyMode` 与 `maxHops` 随群组保存，静音标记按成员存于 `chat_preference`。新增的服务方法为 `leaveGroup`、`deleteGroup`、`restoreGroup`、`deletedGroups`、`purgeExpiredGroups`、`editMessage`、`deleteMessage`、`restoreMessage`、`toggleReaction` 和 `setPinned`。聊天存储字段以可选值新增，现有存储无需改动即可打开。

`chatPage` 新增 `leaveGroup`、`deleteGroup`、`restoreGroup`、`editMessage`、`deleteMessage`、`restoreMessage`、`reactMessage` 和 `pinMessage`。`chatPage/removeMember` 现在返回群组和被冻结的交接数量。

## 迁移

`removeMember` 的调用方改为读取 `result.channel`。`SpaceChatService` 和 `SpaceChatPort` 的其他实现必须提供新增方法。客户端允许列表必须加入 `chatPage/editMessage`、`chatPage/deleteMessage`、`chatPage/restoreMessage`、`chatPage/reactMessage` 和 `chatPage/pinMessage`。存储数据无需转换。
