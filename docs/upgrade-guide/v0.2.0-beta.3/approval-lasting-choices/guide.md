---
kind: upgrade-guide
description: "Lasting approval choices the Host refuses are no longer offered, and an allowance may name no grantor."
---

# Approval choices and unnamed allowances

English | [中文](guide.zh.md)

## Change

- A draft a person wrote takes only `once`; `allowRequest` refuses `session`, `hour`, and `always` with `inbox.scope-not-offered`. A draft that names no Session refuses `session`.
- `grantedBy` of a stored allowance, and `by` of an `allowance` entity, are absent when no member can be named. The interface then says the approver is unknown.
- `ctx.autonomyAllowances.grant` accepts `once` without a Session; it covers one call in any Session of the agent.

## Migration

1. Code that calls `allowRequest` reads `onceOnly` and `sessionless` on the inbox entity and offers only what they allow.
2. Code that reads `grantedBy` or `by` handles their absence.
3. To confirm, open a draft a person wrote and check that the card offers no other choice than allowing once.
