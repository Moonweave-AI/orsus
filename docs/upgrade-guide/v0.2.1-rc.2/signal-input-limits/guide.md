---
kind: upgrade-guide
description: Signal inputs require body tags for clustering and use namespaced dedupe keys and bounded retention.
---

# Signal input limits and routing

English | [中文](guide.zh.md)

## Change

The experimental signals plugin clusters only when at least two body tags and embedding similarity match. Caller entity lists no longer supply entities, and feed trust is always untrusted. Published timestamps are clamped to the pipeline clock and story window. `maxDedupeChars` now requires at least 71; stored keys use `raw:` or `sha256:` prefixes. Story and source limits and retention can discard records. Message records retain authorization scopes; older messages without scopes cannot be delivered. Previously stored dedupe keys do not match the new namespace.

## Migration

1. In the signals row of `cordis.yml`, raise `maxDedupeChars` to at least 71 if configured below it. Set `maxStories` and `maxSignalsPerSource` to the deployment's retention and source limits.
2. Preserve source body hashtags or mentions when supplying feed records. Do not rely on caller `entities` or `trust` to control clustering or verification.
3. Archive any experimental signal stores that must be preserved before enabling retention. Re-ingestion can produce a new brief for records stored with earlier dedupe keys. Messages must be ingested with their account and conversation scope to become deliverable.
4. Confirm that only authorized recipients receive message briefs and that the returned receipt names the subscribed duty. See the [package reference](../../../../packages/experimental/signals/README.md) for limits and retry guarantees.
