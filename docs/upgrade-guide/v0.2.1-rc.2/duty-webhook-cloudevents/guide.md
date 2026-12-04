---
kind: upgrade-guide
description: "Duty webhook rules now deliver a CloudEvents 1.0 envelope as the trigger payload and deduplicate by `[type, source, id]`, and `connector` joins the untrusted trigger source kinds."
---

# Duty webhook triggers carry CloudEvents envelopes

English | [中文](guide.zh.md)

## Change

`createDutyWebhookRule` used to deliver the raw provider event as the trigger payload and deduplicate with `[kind, source, deliveryId]`. It now normalizes each delivery through `createCloudEventParser` and delivers the serialized CloudEvents 1.0 envelope:

- The provider event moves to the envelope's `data` attribute. The envelope adds `source` (`cantilune:webhook/<instance>`), `type` (`ai.moonweave.cantilune.webhook.<kind>`), `subject`, `time`, a `trust` label, and the `dedupkey` and `clusterkey` extensions.
- `TriggerEvent.dedupeKey` is the JSON of `[type, source, id]`, so keys recorded before the upgrade no longer match redelivered events.
- `DutyWebhookRuleOptions` gains an optional `subject(event)` that names what a delivery is about; it defaults to the delivery id.
- A delivery whose envelope is refused throws `CloudEventError` with a stable `code`; an oversized delivery still throws `DutyWebhookEventTooLargeError`.
- `TriggerSourceKind` gains `connector`, which admission treats as `untrusted` like `webhook`, `feed`, `channel`, and `page`.

Duties and extensions that read `payload_json` of a webhook trigger, match its `dedupe_key_json`, or switch exhaustively over `TriggerSourceKind` are affected.

## Migration

1. Read the provider event from the envelope's `data` attribute in code and duty instructions that parse webhook trigger payloads.
2. Stop matching the old `[kind, source, deliveryId]` dedupe key; use `dedupkey` or `TriggerEvent.dedupeKey`.
3. Pass `subject` to `createDutyWebhookRule` when events from several sources about one thing should share a `clusterkey`.
4. Add a `connector` case to exhaustive switches over `TriggerSourceKind`.
5. Confirm that the `payload_json` of a webhook-triggered turn contains `specversion`, `type`, and `data`, and that `trust: untrusted` still appears in its `[DUTY TRIGGER]` block.
