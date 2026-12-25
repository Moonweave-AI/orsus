---
kind: upgrade-guide
description: "Checkpoints save the workspace files, reverting to one replaces files on disk, checkpoints created earlier cannot be reverted to, and restoring moves from the branch menu to the Session summary."
---

# Reverting to a checkpoint restores the files

English | [中文](guide.zh.md)

## Change

Creating a checkpoint of a work session stored only a record, and reverting to it marked that record without changing any file. Both now act on the workspace.

- `createCheckpoint` saves the files that Git does not ignore as a commit under `refs/orsus/checkpoints/`. It is refused when the Session has no folder, the folder is not in a Git work tree, or its files are in an isolated environment.
- `requestRevert` replaces the workspace files with the saved ones. It stops a running turn first and keeps the replaced files as a new checkpoint. As before, an agent needs an approval.
- `reopenCheckpoint` undoes the revert on disk. An agent now needs an approval for it too.
- The agent of the Session is told about a restore made by someone else.
- A `checkpoint` entity carries `snapshot` when files were saved, and `replacedBy` when a restore kept them. A checkpoint created before this version has no `snapshot`: `requestRevert` answers `checkpoint.no-snapshot`.
- The branch menu below the composer still creates checkpoints. The list and the restore command are now on the changes page of the Session summary, and restoring asks for confirmation.

Commits already pushed, requests already sent, and the conversation are not rolled back. Deleting a checkpoint also deletes its reference.

## Migration

1. Create a new checkpoint in every work session that you may want to return to. The earlier ones stay in the list as "no files saved".
2. In scripts and agents that call `requestRevert` to mark a record only, stop the call or expect files to change, and handle the `checkpoint.*` refusals.
3. To confirm, create a checkpoint, change a file, open the summary's changes page, choose Checkpoints, restore, and check that the file returned and that a checkpoint named "Before restoring …" was added.
4. To remove saved states that you no longer need, delete their references with `git update-ref -d refs/orsus/checkpoints/<id>`.
