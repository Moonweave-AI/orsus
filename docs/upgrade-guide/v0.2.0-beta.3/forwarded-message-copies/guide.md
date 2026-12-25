---
kind: upgrade-guide
description: "Messages can be forwarded; an earlier build cannot open the message data once a forwarded original has been deleted."
---

# Forwarded messages are not readable by earlier builds

English | [中文](guide.zh.md)

## Change

A message can be forwarded to other conversations. The copy refers to the original: while the original is deleted, the copy is stored without text or attachments where a reader can get them, and a forwarded copy cannot be edited. Earlier builds reject such a row and then fail to open the whole chat message domain. There is no downgrade support.

## Migration

No step is needed to upgrade. Back up the data directory first if you may have to return to an earlier build, and restore that backup rather than running the earlier build on the upgraded data.
