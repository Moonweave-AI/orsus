---
kind: upgrade-guide
description: "Chat groups can be left, deleted, and restored; messages can be edited, deleted, reacted to, and pinned; removing a member returns the cancelled handoffs."
---

# Chat groups gain a lifecycle and message actions

English | [中文](guide.zh.md)

## Change

`SpaceChatService.removeMember` now returns `{ channel, cancelled }` instead of the channel, and it freezes the open handoffs that involved the removed member. `groupLimits()` adds `groupRetentionDays`, and the chat plugin adds the `groupRetentionDays` setting (1 to 365, default 30). A group's `replyMode` and `maxHops` are stored with it, and a muted flag is stored per member in `chat_preference`. The new service methods are `leaveGroup`, `deleteGroup`, `restoreGroup`, `deletedGroups`, `purgeExpiredGroups`, `editMessage`, `deleteMessage`, `restoreMessage`, `toggleReaction`, and `setPinned`. Chat storage fields were added as optional values, so existing stores open unchanged.

`chatPage` adds `leaveGroup`, `deleteGroup`, `restoreGroup`, `editMessage`, `deleteMessage`, `restoreMessage`, `reactMessage`, and `pinMessage`. `chatPage/removeMember` now returns the group and the number of frozen handoffs.

## Migration

Callers of `removeMember` read `result.channel`. Other implementations of `SpaceChatService` and `SpaceChatPort` must provide the new methods. Client allowlists must add `chatPage/editMessage`, `chatPage/deleteMessage`, `chatPage/restoreMessage`, `chatPage/reactMessage`, and `chatPage/pinMessage`. Stored data needs no conversion.
