---
kind: upgrade-guide
description: "New provider Session events use Cantilune identifiers that earlier readers may reject."
---

# Provider Session event identifiers

English | [中文](guide.zh.md)

## Change

The Session-log uploader writes `session-log-cantilune/delivery-accepted`, and web search writes `web/cantilune-search-llm-request`. Earlier versions used the corresponding `session-log-deepseek/delivery-accepted` and `web/deepseek-search-llm-request` identifiers. Current readers retain both identifiers, preserve historical payloads, and fold both delivery markers into the same Session and format generation's upload watermark. Stored historical event identifiers are not renamed.

The new events are required on read. An earlier reader without those identifiers rejects a log containing them before changing its generation files. The Session format number stays unchanged; this does not promise downgrade support. See the [compatibility acknowledgement](../../../persistence-changes/2026-11-07-native-context-cost-and-provider-events.md).

## Migration

1. Upgrade every process that reads the same Session store together. Keep the existing Session directory and its generation files; do not rename event strings or regenerate historical logs.
2. Update custom event consumers to recognize both old and new identifiers. Treat both delivery markers as the same watermark only when their Session id and format generation match the upload source.
3. Open an existing Session with the upgraded reader and resume normal use. Confirm that its recorded messages remain available. If an older executable reports an unsupported required event after the upgrade, resume with the upgraded executable; do not remove records to force the older reader to open it.
