---
kind: upgrade-guide
description: "AI member conversations default to the current authorized space and retain configured tools under native permission policy."
---

# AI member scope and Teams dispatch

English | [中文](guide.zh.md)

## Change

New AI member conversations default to readable and writable scope in the current space, intersected with the authorizing person's live page permissions. Configured tools retain their native permission preset, sandbox, and approval policy. Explicit member mentions submitted from the composer create durable tasks; AI assignments start native execution, while human assignments remain queued for their existing person identity. Typing and candidate selection do not dispatch. The native `canti_agent_dispatch` tool now advertises only `limits.maxTokens`; `limits.maxTurns` and `limits.timeoutMs` were advertised despite being unsupported and remain rejected.

## Migration

1. Set `readableScope` and `writableScope` to `selected` through `space.upsertAgent` when an AI member must use explicitly selected pages. Retain the required work set and configured `toolPreset`; page scope does not replace sandbox or approval configuration.
2. Use `teams.sendMessage` for committed member dispatch and reuse the same `requestId` and message contents after a lost response. Inspect `failed` or `interrupted` receipts and their linked task or run before starting another attempt. `sent` means admission, never completion or human acceptance.
3. Select collaborators explicitly. Communication and delegation retain current actor, page, session, and space policy checks. Confirm a revoked page cannot be read through `space_read`, a foreign space is rejected, and a repeated Send returns the original task and run. See the [controller reference](../../../../packages/api/space-controller/README.md).

4. Supply the current human `actorId` in every `space.upsertAgent` request. The Host requires active editor membership and write permission on an existing AI member page; guests and revoked actors are rejected. `owner` retains local-owner authority. Calls from a non-local peer cannot select an arbitrary actor.

Remove `limits.maxTurns` and `limits.timeoutMs` from `canti_agent_dispatch` calls and custom `CantiluneArguments<'agentDispatch'>` values. Retain `limits.maxTokens` when a token budget is needed; confirm the published tool schema lists no unsupported limit fields.

`space.sendAgentMessage` now requires explicitly selected collaborators and the sender’s current authorized native conversation; it rejects an inactive task scope and records actual Session delivery instead of writing a substitute comment.
