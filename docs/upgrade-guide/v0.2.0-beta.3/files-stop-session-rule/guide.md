---
kind: upgrade-guide
description: "Stopping an agent from Files follows the rule for stopping its Session."
---

# Stopping an agent from Files follows the Session rule

English | [中文](guide.zh.md)

## Change

- The `stopFileWriter` workspace action applies the rule of the Session's own stop action to the Session that is writing the file, and for a subagent also to its parent. A member without that right is refused with `file.stop-forbidden`, even with a member role in the file's Space. A viewer with an approved request for the Session may stop it.
- A file that is being written carries `stoppable: true` only for a member who may stop the turn. The Files page shows Stop only then.

## Migration

1. A client that calls `stopFileWriter` shows its stop control only for a file with `stoppable`, and reports `file.stop-forbidden`.
