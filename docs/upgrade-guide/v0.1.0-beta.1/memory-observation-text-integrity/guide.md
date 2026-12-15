---
kind: upgrade-guide
description: "New Orsus observations preserve submitted text and use literal Unicode citation coordinates."
---

# Orsus Memory observation text and citations

English | [中文](guide.zh.md)

## Change

New observations use `observation.v2`. They preserve submitted line endings, decomposed characters, surrounding whitespace, and astral characters. Text receipts report `content_sha256` as SHA-256 of the submitted UTF-8 text. Citation offsets count Unicode code points in this text. HTTP receipts and presented evidence identify `literal_v2` in `source_coordinate_space`. Older observations retain their stored canonical text, digest, and offsets under `canonical_v1`. A historical evidence receipt without a coordinate marker leaves this distinction unknown.

Source-event retries compare a separate digest of NFC text with normalized line endings and the object locator. Canonically equivalent text for the same event, session, and scope returns the first committed text and its digest. Earlier observations keep their original deduplication rules. Text containing NUL or an unpaired surrogate fails validation. Locator-only observations supply no text span.

## Migration

1. Apply PostgreSQL migration `026` or open the database with SQLite schema `14` before using literal observation text. Keep the existing observations and tombstones.
2. Use the committed `content_sha256` and coordinate space to build citations. For new sources, compute half-open Unicode code-point offsets in the committed literal text. If a retry submitted an equivalent alternative, retrieve the original stored observation before computing offsets.
3. Continue using saved canonical text and offsets for legacy observations. Preserve the historical digest and coordinate marker when reading or exporting evidence. Treat a missing marker as unknown.
