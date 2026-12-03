---
kind: upgrade-guide
description: "Duty webhook sources no longer accept a `verified` trust option; admission assigns trust by source kind."
---

# Duty admission assigns trust by source kind

English | [中文](guide.zh.md)

## Change

A duty webhook source could be configured with `verified` so that its events carried `verified` trust. The option is removed. Admission now assigns the trust of every trigger event from its source kind, and a producer's claim can only lower it:

- `webhook`, `feed`, `channel`, and `page` events are `untrusted`.
- `heartbeat`, `schedule`, and `space-event` events are `internal`.
- `verified` is possible only for owner-authored `chat` or `owner` items that carry an authenticated `principal`; without one they are `untrusted`.

Residents therefore receive webhook content as untrusted input under the autonomy service's untrusted-input caps. Hosts and code that pass `verified` to `createDutyWebhookRule` options are affected.

## Migration

1. Remove `verified` from webhook rule options in Host code and configuration.
2. Do not rely on webhook events reaching a resident as `verified` or `internal`. Route actions that need owner authority through an owner-authored item with a `principal`.
3. Confirm that `trust: untrusted` appears in the `[DUTY TRIGGER]` block of a webhook-triggered turn.
