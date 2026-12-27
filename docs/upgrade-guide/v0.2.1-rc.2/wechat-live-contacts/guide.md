---
kind: upgrade-guide
description: Live WeChat conversations, friends and groups, and a changed list_conversations result.
---

# Read WeChat conversations, friends and groups live

English | [中文](guide.zh.md)

## Change

The WeChat reader now also reports the contact list: friends, groups, official accounts and strangers, each group's owner, announcement and members, and each member's group nickname. The native service answers `list_contacts`, `get_group`, `recent_conversations` and `get_change_marker`, and every message item carries `fromSelf`. Group messages lose the native sender line, and quoted replies, links and other cards keep their visible text. The store schema moves to version 7, adding the contact copy and conversation indexes; an older service refuses the upgraded store, so keep a backup before activation.

A configured source checks its files between sweeps and sweeps again as soon as a message, contact or group database changes, so new messages, friends and group edits appear without waiting for the next interval. The sweep interval of a newly connected source now defaults to 30 seconds because changes drive the sweep. `wechatSources[].watchIntervalMs` sets the check delay of a source; `wechatOnboarding.watchIntervalMs`, `wechatOnboarding.intervalMs` and `wechatOnboarding.media` set the delay, sweep interval and decoded-media limits of a source added through local discovery. A sweep that cannot read some databases reports `locked_databases` instead of failing, and a source reads keys saved under the product's earlier name when no key exists under the current one.

The `messages_list_conversations` tool result changed: each conversation now carries `name`, `kind`, `memberCount` and `lastMessage` instead of `messageCount` and `lastMessageAt`, and conversations come back most recently active first. Two read-only tools are added: `messages_list_contacts` lists friends, groups and official accounts, and `messages_group` returns one group with its members. The message API gains `wechatConversations`, `wechatMessages`, `wechatContacts`, `wechatGroup`, `wechatImage` and a `wechatFollow` change stream, and the settings fields `changeIntervalMs`, `imageMaxBytes` and `automationMaxMessages`. Local discovery now also searches the fixed Windows and Linux WeChat locations; only packaged macOS Desktop bundles a verified reader, so Windows and Linux report a missing runtime until a verified reader is configured.

## Migration

1. Upgrade the native service and the WeChat reader together; the reader sends the contact list and `fromSelf`, and the service stores schema 7. Keep a private backup of the message store before activation, because an older service refuses it.
2. Replace any direct use of `messages_list_conversations` fields `messageCount` and `lastMessageAt` with `lastMessage` and `memberCount`. Automations that read captured messages continue to work; the bridge now forwards every new message up to `automationMaxMessages`, oldest first.
3. Leave `wechatSources[].watchIntervalMs` unset to keep interval-only sweeps, or set it to check for changes between sweeps. New sources added through the WeChat settings page take their delays and media limits from `wechatOnboarding`.
