---
kind: upgrade-guide
description: "Chat advances its message storage to version 2 to retain files and references with a message."
---

# Chat message storage advances to version 2

English | [中文](guide.zh.md)

## Change

The Chat Host opens the `chat_message` storage domain at version 2. Version 2 can store messages made up of files or references. The previous release expects version 1.

## Migration

1. Start the upgraded Host with the existing storage directory. Its first Chat startup upgrades the domain and retains the existing message rows.
2. Open a channel with existing messages and check that its history loads. Send a selected file and check that it can be downloaded from the posted message.
