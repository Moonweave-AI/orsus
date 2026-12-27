---
kind: upgrade-guide
description: "A permission given for this session now ends when a machine starts another job in that Session."
---

# Expect approvals to be asked again for each job

English | [中文](guide.zh.md)

## Change

Before, a permission given “for this session” lasted as long as the Session, also in Sessions that automations, webhooks, schedules and agent messages reuse. Now it ends when a new job starts: a webhook, duty, schedule or work delivery, an agent's chat message, or a new task on this computer. This covers remembered autonomy patterns, stored session allowances, the Inbox mirror of them, computer-use application access and added writable folders. A conversation that a person continues keeps them, and standing settings do not change.

## Migration

1. For access that must hold across runs, set a standing rule or setting instead of answering “for this session”.
2. Programs that write Session events can append `session/grants-ended` to end the permissions of a Session.
3. Verify with a scheduled task that needs approval: the second run asks again.
