---
kind: upgrade-guide
description: "Every Session saves its workspace files as a checkpoint before its first turn, and old automatic checkpoints are removed."
---

# Sessions save a checkpoint when they start

English | [中文](guide.zh.md)

## Change

With the organization profile, a Session in a Git work tree now saves its workspace files before its first turn, as a commit under `refs/orsus/checkpoints/`. The index, HEAD, branches, stash, and files stay as they are. The first tool call waits for the save. When nothing can be saved, the checkpoint list says why.

The newest 200 automatic checkpoints are kept for 30 days; older ones are removed with their references. Checkpoints that a member saved are not removed by these limits. Deleting a checkpoint now deletes its reference.

## Migration

No action is required. To change the limits, set `startCheckpointTimeoutMs`, `startCheckpointMaxFiles`, `startCheckpointMaxBytes`, `startCheckpointKeep`, or `startCheckpointKeepDays` on the `@moonweaveai/orsus-experimental-workspace-comms` entry in `cordis.yml`. To confirm, send a first message in a new Session and open the checkpoints of its summary.
