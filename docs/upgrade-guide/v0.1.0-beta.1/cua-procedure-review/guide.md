---
kind: upgrade-guide
description: "CUA routines compiled with Memory enabled require human approval before replay and no longer create local skill files."
---

# Approve learned CUA routines before replay

English | [中文](guide.zh.md)

## Change

With `ctx.memoryEngine` mounted, `cua_compile_skill` used to register the skill immediately and write files in `~/.orsus/skills` or `persistDir`. It now saves a candidate in Memory for the bound Agent or, for an unbound Session, the current Session. Replay checks approval even in the process that compiled the routine. A profile without Memory still uses local files.

## Migration

1. Update callers of `cua_compile_skill` to read `ingestedInMemory`, `procedureId` and `reviewState`. With Memory enabled, stop relying on `persistDir`, `persistedSkillPath` or `registeredInCatalog` to locate the routine.
2. Open Memory and review the candidate’s steps and environment. If a routine exists only in local files or under an older unbound Agent ID, record and compile its steps again in the intended Session. Existing files stay in place.
3. Approve only routines you trust. Run `cua_replay_skill` in a matching environment with `skillName` set to the approved procedure ID. Confirm that `procedureId` matches and `outcomeRecorded` is true.
