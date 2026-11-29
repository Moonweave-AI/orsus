---
kind: upgrade-guide
description: Agents create agents only inside their own grants and count, canti_team_apply create waits for an owner decision in a member's Session, and session or hour allowances are bound to the approved operation and refused for sensitive calls.
---

# Agents grant no more than they hold

English | [中文](guide.zh.md)

## Change

An agent that creates an agent now hands out no more than it holds. Each autonomy class of the new agent is capped at the creator's level, and its daily cost limit at what remains of the creator's after the agents the creator already created. An agent may have created at most `agentDefaults.maxAgentsPerCreator` (default 5) unarchived agents; the next creation fails with `resident-profile/creator-limit`. Human creators are not limited.

`ctx.agentLifecycle.createForOwner`, reached by `canti_team_apply create`, now acts as the calling Session. A resident's Session creates as that agent. A member's own Session no longer decides its own approval: the call posts an Inbox draft and fails with `resident-profile/approval-required` until the owner decides it, and repeating the call with the same `requestId` completes the creation. A call with no Session fails with `resident-profile/forbidden`.

An allowance chosen as "this session" or "1 hour" now covers only the approved operation: calls whose `operation` or `action` argument has the approved value, otherwise calls with the same arguments. It is refused for sensitive calls: `message-human`, `external-send`, `merge-deploy`, `spend` and `workforce` classes, shell tools, and terminal input. Those calls are approved one at a time. The call itself still runs, and the refusal is logged. The Inbox row lists the offered lifetimes in `toolCall.allowanceScopes`, and the Allow menu shows only those. `AutonomyService` gains `approvalScopes`, and `GrantAllowanceRequest` gains `actionClass`.

## Migration

1. Providers of `AutonomyService` implement `approvalScopes(residentId, toolName, input)`.
2. Callers of `ctx.autonomyAllowances.grant` pass the approved call's `matcher` and `actionClass`.
3. Tools or clients that call `canti_team_apply create` in a member's Session handle `resident-profile/approval-required`: have the owner approve the Inbox item, then repeat the call with the same `requestId`.
4. Raise `agentDefaults.maxAgentsPerCreator` in `cordis.yml` for agent creators that need more agents.
5. Confirm that an agent with task level 1 creates an agent with task level 1 at most, and that a shell approval offers only this time and always.
