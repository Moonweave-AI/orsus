---
kind: upgrade-guide
description: "A chat group can let every agent answer; an earlier build cannot open the message data once a group uses that rule."
---

# Groups where every agent answers are not readable by earlier builds

English | [中文](guide.zh.md)

## Change

A group's `replyMode` accepts a third value, `all`: a message that names no agent goes to every agent of the group. `lead` and `mention` work as before, and groups keep their stored rule. Earlier builds reject a group stored with `all` and then fail to open the whole chat message domain. There is no downgrade support.

## Migration

No step is needed to upgrade. Code that switches on `replyMode` must handle `all`. Back up the data directory first if you may have to return to an earlier build, and restore that backup rather than running the earlier build on the upgraded data.
