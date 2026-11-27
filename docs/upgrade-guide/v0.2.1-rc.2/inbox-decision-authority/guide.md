---
kind: upgrade-guide
description: "Inbox decisions now require the current role or page access and report the new role-required refusal code."
---

# Inbox decisions require current authority

English | [中文](guide.zh.md)

## Change

Previously any active recipient could approve or reject an item. Now approvals, drafts, proposals, and requisitions need the Space owner role at the time of the decision, and an Agent's request needs its persona page in that Space. Approving an automation request needs its current authorizer with write access to the rule's scope page; the authorizer or an owner of that page's Space may reject it. Current owners of the deciding Space are now added to open items, including stored ones at startup. This also applies to non-owner humans named in a resident's charter escalation or `fallbackApprovers`: they still receive the item but cannot decide it. `inbox.decide` reports `failed[].code: 'role-required'`. See [Inbox](../../../../packages/experimental/client-ui-home-inbox/README.md#use-this-package).

## Migration

1. Handle the added recipients and the `rerouted` inbox change in custom inbox consumers. Custom `HumanInboxService` providers implement `registerRecipientRouter` and the `admit` argument of `post`; custom automation space ports implement `owners`.
2. Handle `role-required` in custom clients of `inbox.decide`.
3. Confirm that an owner can approve a pending tool call and a demoted member is refused.
