---
kind: upgrade-guide
description: "A conversation belongs to one device and one folder; a started conversation keeps both, and another choice opens a new conversation there."
---

# Choose the device and folder before the first message

English | [中文](guide.zh.md)

## Change

A conversation now has a pair: the device (this computer, an SSH host or an agent computer) and a folder on that device. The conversation bar and Files always show the same pair, and a change in one changes the other.

Before the first message you can change the device and the folder freely. After the first message the conversation keeps both, because its files and terminals belong to that device. Choosing another device or folder then opens a new conversation there.

For developers: `working-directory/change` events carry an optional `location`; older events without it mean the folder recorded before. `environmentView.switchTarget` and `environmentView.selectTargetDirectory` refuse a started conversation with `environmentView/in-use`, and answer before the connection is ready. `directoryPicker.list` and `workspaceFiles.list` take an options argument before the abort signal. A folder that is not on this computer fails with the code `WORKING_DIRECTORY_NOT_ON_HOST`.

## Migration

1. Existing conversations need no change. If one shows a folder that belongs to another device, choose the device and folder once; the choice opens a new conversation there.
2. In your own plugins, pass `undefined` or `{ fresh: true }` before the signal when you call `directoryPicker.list` or `workspaceFiles.list`.
3. In your own plugins, open a new conversation instead of moving a started one to another device.
