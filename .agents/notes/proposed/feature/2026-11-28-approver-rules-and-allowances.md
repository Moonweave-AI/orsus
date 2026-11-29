# Agent Note: Approver rules, permanent decisions and allowances

Status: proposed

English | [中文](2026-11-28-approver-rules-and-allowances.zh.md)

## Problem

Approvals have no single definition of who decides, whether a decision can be reversed, and how a member grants a repeated permission. Without one, an agent can approve its own request or a member can silently widen a grant.

## Proposal

Approvers:

- Only human members who are the org owner or an admin decide an approval.
- A Space-scoped item can also be decided by that Space's owners and the humans named in the charter.
- Agents never decide.

A decided approval cannot be undone, and the Inbox has no undo for it. Reopen applies only to a personal "done" item.

"Always allow" is a charter permission change from `ask` to `write`. It is applied through the existing compare-and-swap, and the member's decision is the approval reference.

An allowance is "this time", "this session" or "1 hour". It is stored, revocable, and every use is logged.

## Alternatives considered

**Let any member decide.** Rejected: it ignores the owner and admin roles.

**Allow undo of a decided approval.** Rejected: the approved work may already have run, so undo would claim a reversal that did not happen.

**Keep allowances in the client.** Rejected: they would not be revocable or logged.

## Acceptance criteria

An agent decision is refused. A non-approver member is refused. "Always allow" changes the charter through the existing compare-and-swap. An allowance expires on schedule, can be revoked, and logs each use.

## Risks

The Space owner set and charter names are read at decision time, so a changed charter changes who may decide pending items.
