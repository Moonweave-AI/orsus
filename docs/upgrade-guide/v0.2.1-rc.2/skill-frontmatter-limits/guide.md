---
kind: upgrade-guide
description: "Skills whose name exceeds 64 characters or whose description exceeds 1024 characters no longer load."
---

# Skill name and description limits follow the Agent Skills specification

English | [中文](guide.zh.md)

## Change

The skill loader now enforces the [Agent Skills](https://agentskills.io/specification) limits: names of at most 64 characters and descriptions of at most 1024 characters. A skill whose `name` is longer than 64 characters or whose `description` is longer than 1024 characters is ignored with a warning in the log; it used to load. A `compatibility` text over 500 characters, a non-string `license`, a non-mapping `metadata`, or a malformed `allowed-tools` is dropped from the skill with a warning, and the skill still loads. A directory name that differs from `name` only warns. Skills that follow the specification are unaffected.

Providers also gain optional fields: `SkillSummary` carries `license`, `compatibility`, `allowedTools`, and `publication`, and `SkillProvider` may implement `readResource`, `pendingReviews`, and `review`. Existing providers keep working. Third-party skills stay hidden until a person submits `/skill-review approve <name> <digest>`; the review ledger needs the key file `reviewKeyPath` (default `<dshHome>/skill-review.key`).

## Migration

1. Search the skill roots for warnings that start with `skill file` and end with `the limit is 64` or `the limit is 1024`.
2. Shorten the named `name` or `description` in that `SKILL.md`, keeping the name equal to its directory name.
3. Confirm the skill appears in the session skill catalog after the next catalog refresh.
