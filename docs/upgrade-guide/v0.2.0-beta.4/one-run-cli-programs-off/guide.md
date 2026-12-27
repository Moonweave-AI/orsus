---
kind: upgrade-guide
description: "CLI agents that run once under their own rules are off until a member switches them on, and worker runs always ask."
---

# Switch one-run CLI programs on again

English | [中文](guide.zh.md)

## Change

A CLI program that Orsus runs once (protocol `cli` or stream JSON) cannot ask Orsus before it acts. Such a program is now off until a member switches it on, also a custom one saved by an earlier version. Dispatch, fan-out, failover, follow-up turns and launch refuse a program that is off.

Claude Code and Codex worker runs now ask through Orsus even when the deployment sets their permission mode to `dontAsk` or `never`. The organization profile forwards their approval requests.

## Migration

1. Open Settings, then CLI agents. Switch on each program you trust to change files without asking. Where **File access** is offered, choose **Read only**.
2. Remove reliance on `dontAsk` or `never` for worker runs: answer the question in the worker's tab, or choose the worker's permission mode in CLI agents.
3. Verify by dispatching a harmless task. A switched-off program is refused; a switched-on one runs.
