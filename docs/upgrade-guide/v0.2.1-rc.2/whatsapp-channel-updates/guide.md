---
kind: upgrade-guide
description: "WhatsApp Channels F2 uses channel updates when no view is specified."
---

# WhatsApp Channels F2 defaults to updates

English | [中文](guide.zh.md)

## Change

A WhatsApp Channels F2 read or automatic collection with no resource previously returned the followed-channel list. It now returns recent channel updates.

## Migration

1. To keep collecting the list, stop the existing WhatsApp Channels F2 subscription in Feed, select **Followed channels**, and enable automatic collection there. Callers can set `resource` to `followedChannels`.
2. Read F2 in **Followed channels** and confirm the results show channel names. Select **Channel updates** for recent posts.
