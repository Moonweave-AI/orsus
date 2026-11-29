# Agent Note: Agents create agents on one resident runtime

Status: proposed

English | [中文](2026-11-28-agents-create-agents-one-runtime.zh.md)

## Problem

Organization agents are created through two paths. The Space `AgentRecord` is written by `canti_team_apply create`, while resident agents are written by `AgentLifecycle`. Two creation paths give two sets of capabilities, and the question of who may create an agent has no single answer.

## Proposal

Every agent is a resident. `AgentLifecycle` is the only creation, configuration and retirement path, and the Space `AgentRecord` becomes a projection that `AgentLifecycle` writes. `canti_team_apply create` calls `AgentLifecycle` instead of writing the record. Committed persistence generations are never moved or deleted; the record projection is introduced by an adjacent migration.

An agent creates, configures and retires agents under its autonomy:

- An agent with Full autonomy acts without an approval, inside the creator's own grants.
- An agent with Ask autonomy files a request that a member approves.
- No creator grants more than it holds, so a new agent never exceeds its creator.

## Alternatives considered

**Keep two agent kinds with per-kind capability cuts.** Rejected: members and agents would need separate rules for every capability, and MCP access would differ by kind.

**Only members create agents.** Rejected: it blocks delegation, which is the reason for Full autonomy.

**Allow any agent to grant freely.** Rejected: privilege escalation through a new agent.

## Acceptance criteria

`canti_team_apply create` produces a resident agent through `AgentLifecycle`. A Full-autonomy creator succeeds inside its grants and is refused above them. An Ask-autonomy creator produces an approval item. The Space record reflects every lifecycle change.

## Risks

The projection can lag the resident record, so surfaces read it only through the sync seam. Existing Space-only agents need a one-time migration to residents.
