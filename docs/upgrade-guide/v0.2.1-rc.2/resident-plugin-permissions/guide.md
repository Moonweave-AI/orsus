---
kind: upgrade-guide
description: "Resident tool calls are now governed by per-plugin read, ask, and write permissions over provider effect leases, which replace the autonomy read-tool registration."
---

# Resident plugin permissions are enforced

English | [中文](guide.zh.md)

## Change

- `ctx.autonomy.registerReadTool` and `readToolLease` are removed. Providers call `ctx.tools.attestEffect(definition, { plugin, effect })`; policies call `ctx.tools.effectLease(definition, args)`. `AutonomyService.evaluate` takes `'read'`, `'write'`, or undefined instead of a boolean, and `AutonomyInboxPort` requires `describeApproval`. `HumanInboxService` requires `describeToolApproval`.
- Residents could execute only `resident_charter_read`. They now run attested [shell, file, search, web, memory, skill, to-do, and MCP tools](../../../../packages/experimental/autonomy/README.md#understand-the-implementation) as `capabilities.pluginPermissions` and the autonomy level allow. A charter without the map reads every plugin and cannot write, including memory writes. A plugin missing from a stored map is unavailable, even when selected.
- Turns stay capped at level 1, where reads are drafted too, unless a Host producer verifies them or you turn on the new autonomy setting `verifyHumanPrompts` (default `false`). With it, a prompt you submit as the Host owner in a resident's own thread lifts the cap, but only while that Session's log holds [no unverified input](../../../../packages/experimental/autonomy/README.md#input-trust). Sessions whose earlier prompts were logged without `ownerEntry` never qualify. The `org-system-profile` bundle turns the setting on and adds shell, file, file search, and web tools to its `resident` preset.
- Prompt sources can now record `ownerEntry`, only for resident-bound Sessions. A new `api-session/records-owner-prompt` event decides this. An edit of a queued prompt that the owner did not submit removes it. `RecallSpec` requires `recordUse`, and `memory_recall` no longer postpones the decay of recalled facts unless the resident may write the memory plugin.
- `ask` writes post an `approval` inbox item with a `toolCall` field. At startup the human inbox expires open tool approvals left by the previous process. The answerer now also serves child and fork Sessions of a resident.
- New autonomy setting `maxApprovalArgumentChars` (default 100000).

## Migration

1. Replace `registerReadTool(tool)` with `ctx.tools.attestEffect(tool, { plugin: '<package name>', effect: 'read' })` in each provider, and add the new members to your own implementations of the two interfaces.
2. For every resident that must write, amend its charter with an approved `pluginPermissions` map. List every plugin it uses, including readers: omitted plugins become unavailable. Name memory as `@moonweaveai/dsh-experimental-tool-memory` in both `plugins` and the map.
3. To let your own prompts run resident tools at charter levels, set this on the autonomy row of your profile, then start a new resident thread: `config: { verifyHumanPrompts: true }`. A custom memory provider must leave stored facts unchanged when `recordUse` is false.
4. Confirm that a read-only resident's write returns `AUTONOMY_PLUGIN_READ_ONLY`, and that an `ask` write runs only after you approve its inbox item. Do not give users `ask` permissions before the Inbox page shows the call's plugin, tool, and arguments.
