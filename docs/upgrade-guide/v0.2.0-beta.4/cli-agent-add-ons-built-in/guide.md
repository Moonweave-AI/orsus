---
kind: upgrade-guide
description: "Claude Code and Codex are built in and run the program installed on the computer; their add-ons are no longer offered in Web and Desktop."
---

# Use your installed Claude Code and Codex

English | [中文](guide.zh.md)

## Change

Web and Desktop now run the Claude Code and Codex providers themselves. The add-ons `@moonweaveai/orsus-subagent-claude-code` and `@moonweaveai/orsus-subagent-codex` are no longer offered on the Plugins page there, and a profile that had one switched on drops it at the next start. The tools `subagent_claude_code` and `subagent_codex` go with them; agents start a worker through the command-line agent tools instead. Both providers run the `claude` or `codex` program installed on the computer rather than a copy of their own.

## Migration

1. Install Claude Code or Codex on the computer and sign in there.
2. Open **Settings → CLI agents** and check that the program is found and switched on.
3. Replace `subagent_claude_code` and `subagent_codex` in prompts and skills with a mention such as `@Claude Code`, or let the agent choose a worker.
4. Profiles without the workspace layer, such as headless, keep both add-ons unchanged.
