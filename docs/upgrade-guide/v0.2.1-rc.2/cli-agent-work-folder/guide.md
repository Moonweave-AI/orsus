---
kind: upgrade-guide
description: "Command-line agents started from a conversation work only in that conversation's folder."
---

# Command-line agents use the conversation's folder

English | [中文](guide.zh.md)

## Change

- The `fan_out_harnesses` tool has no `cwd` argument. `HarnessScheduler.dispatch` and `fanOut` ignore the request's `cwd` for a run that belongs to a conversation, and use the conversation's folder before each turn.
- A conversation on an SSH host or an agent computer refuses command-line agents of this computer.
- New resident threads of a Space with a main linked folder on this computer work in that folder instead of `$ORSUS_HOME/workspaces/<space>`. Existing threads keep their folder.
- `assertUsableCwd(prefix, cwd)` has no label argument and throws `UnusableFolderError`. Start failures caused by a folder use the category `folder` or `folder-remote` instead of `configuration`.

## Migration

1. To start a command-line agent in another folder, change the folder of the conversation.
2. If your code reads failure categories, handle `folder` and `folder-remote`.
3. Remove the label argument from calls of `assertUsableCwd`.
