---
kind: upgrade-guide
description: "Older hosts reject automation statistics written with the new run revision."
---

# Upgrade hosts that share automation history

English | [中文](guide.zh.md)

## Change

An earlier host could report the same revision when a run started and when it finished. The history panel could continue showing the earlier state. Each update now advances `runRevision` in the rule's `automation_run` statistics row. New hosts read older rows without that field. Earlier hosts reject rows that include it.

## Migration

1. Stop hosts sharing the same Orsus data directory. If you may need to revert, back up that directory while the hosts are stopped.
2. Upgrade all hosts that access the directory together. Start the new version. Existing `rule_stats` rows need no manual edits.
3. Open Automations and run a test rule that sends a notification to you. Keep the history panel open and confirm that the run reaches its final status.
4. To return to the earlier host, stop the new hosts and restore the pre-upgrade backup. The backup excludes later work.
