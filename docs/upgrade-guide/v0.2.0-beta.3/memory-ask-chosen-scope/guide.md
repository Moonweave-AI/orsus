---
kind: upgrade-guide
description: "Ask on the Memory page searches only the chosen scope; the trace request accepts a scopeId."
---

# Memory Ask keeps to the chosen scope

English | [中文](guide.zh.md)

## Change

**Ask** on the Memory page searched the whole layer when one agent or scope was selected. It now searches that scope only. The `knowledgePage` trace request accepts an optional `scopeId` together with a `layer` other than `all`; a scope the caller may not read is refused as not found.

## Migration

Nothing is required. A client that wants the narrow search sends `scopeId`.
