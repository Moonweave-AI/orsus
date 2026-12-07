---
kind: upgrade-guide
description: "Duty webhook sources no longer accept `verified`, `TriggerEvent.principal` is now branded `TriggerPrincipalId`, and admission verifies active owner standing while capping internal sources."
---

# Duty admission assigns trust by source kind

English | [中文](guide.zh.md)

## Change

A duty webhook source could be configured with `verified` so that its events carried `verified` trust, and `TriggerEvent.principal` accepted a bare `string` without owner verification. The `verified` webhook option is removed, `TriggerEvent.principal` is now branded `TriggerPrincipalId`, and admission assigns the trust of every trigger event from its source kind and verified identity while letting a producer's claim only lower it:

- `webhook`, `feed`, `channel`, `connector`, `page`, and unknown kinds are `untrusted`.
- `heartbeat`, `schedule`, `space-event`, and `automation` events are capped at `internal` (`verified` lowers to `internal`; `untrusted` stays `untrusted`).
- `owner` and `chat` items carrying a `TriggerPrincipalId` keep up to their claimed trust (`verified` included) only when active owner verification succeeds through mounted Host services (`spaceRegistry`, `resolveLocalSpaceOwner`, or `org`) or `DutyServiceOptions.isOwnerPrincipal`; otherwise they fail closed to `untrusted`.
- `chat` items without `principal` that carry `authorResident` for an active, non-archived peer resident are capped at `internal`; all other `chat` items are `untrusted`.

Residents therefore receive webhook content as untrusted input under the autonomy service's untrusted-input caps. Hosts and code that pass `verified` to `createDutyWebhookRule`, pass bare `string` values to `TriggerEvent.principal`, or construct `DutyService` without owner verification are affected.

## Migration

1. Remove `verified` from webhook rule options in Host code and configuration.
2. Wrap authenticated human principals with `TriggerPrincipalId(...)` from `@moonweaveai/cantilune-experimental-duty/types` when emitting `owner` or `chat` triggers.
3. Ensure the Host mounts `spaceRegistry`, `resolveLocalSpaceOwner`, or `org` — or supply `isOwnerPrincipal` via `DutyServiceOptions` / `createDutyPlugin` — so owner-authored triggers verify active owner standing instead of failing closed to `untrusted`.
4. Do not rely on webhook events reaching a resident as `verified` or `internal`; route actions that need owner authority through a verified owner trigger, and pass `authorResident` for peer-resident `chat` triggers that should receive up to `internal` trust.
5. Confirm that `trust: untrusted` appears in the `[DUTY TRIGGER]` block of a webhook-triggered turn and `trust: verified` appears for a verified owner trigger.
