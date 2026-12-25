---
kind: upgrade-guide
description: "Automation webhooks need a secret that belongs to a Space, outside actions are approved only when a member says so, and stored rules use a new format version."
---

# Automation webhooks need a Space secret, and members approve outside actions

English | [中文](guide.zh.md)

## Change

- `POST /api/automations/webhooks/<hook>` and `POST /api/automations/onebot` answer 401 while no secret is configured. Before, they accepted every request.
- The `webhookSecret` setting of `@moonweaveai/orsus-experimental-automations` is replaced by `webhookSecrets`, a list of `space` and `secret` pairs with secrets of at least 16 characters. A request reaches only the rules of the Space its secret belongs to, and a `scopePage` outside that Space answers 403. A non-empty `webhookSecret` stops the plugin from loading.
- A rule saved through `createAutomation`, `updateAutomation`, `createSchedule`, `updateSchedule`, or a duplicate action approves its outside actions only when a member sends `approveExternal: true`. Before, an omitted value approved them. A rule that an agent writes is never approved this way, and its outside actions wait in the Inbox.
- Rules can start from a change of a connected app, test event values, and call a connected app. The `automation_rule` and `automation_run` storage domains are version 3, which an earlier release cannot read. Version 1 and 2 data is upgraded at start.

## Migration

1. Replace `webhookSecret` with `webhookSecrets: [{ space: <Space id>, secret: <value> }]` and give each sending program the secret of the Space it should reach, in `X-Orsus-Webhook-Secret` or as a Bearer token.
2. Update API clients that relied on approval by omission to send `approveExternal: true` for a member's rule.
3. Back up the Host's data before upgrading if you may need to return to an earlier release.
4. To confirm, send a request with the secret and check that the answer lists the runs of that Space's rules.
