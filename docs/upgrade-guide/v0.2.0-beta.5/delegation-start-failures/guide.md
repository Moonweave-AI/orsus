---
kind: upgrade-guide
description: "A command-line agent that fails to start now reports a named category with the end of its error output, within a start time limit."
---

# Handle named delegation start failures

English | [中文](guide.zh.md)

## Change

Before, a failed start of a delegated command-line agent was mostly `category: unknown`. Now Codex, Claude Code and ACP report `not-installed`, `too-old`, `sign-in`, `process-start` (with `code`) or a more specific existing category, followed by an `Error output:` block of at most eight lines with secrets replaced. The parent model sees it, so it is recorded in the parent Session. Codex and ACP also fail as `time-limit` when no thread or session starts within `startTimeoutMs` (default 120000).

## Migration

1. Programs that parse the diagnostic: read the first line’s `category` and allow further lines.
2. For a slow first start, raise `startTimeoutMs` in the `config` of `@moonweaveai/orsus-subagent-codex` or `@moonweaveai/orsus-subagent-acp`.
3. Verify by delegating to a program that is not signed in: the failure says what is wrong.
