---
kind: upgrade-guide
description: "`session/search` answers `session/search-disabled` instead of `gateway/internal` when the deployment keeps no full-text index."
---

# Session search names a missing index with its own code

English | [中文](guide.zh.md)

## Change

The shipped profiles keep no full-text index of messages (`openAt: never` on `session-query-sqlite`). There, `session/search` used to fail with `gateway/internal`, the code of a real fault. It now fails with `session/search-disabled`. A search that breaks for another reason still answers `gateway/internal`. This affects custom clients that call `session/search`.

## Migration

1. Where a client shows an error for a failed search, treat `session/search-disabled` as "no content matches" and keep the matches on titles.
2. To search message text, set `openAt: first-search` on `session-query-sqlite` in a later patch layer.
