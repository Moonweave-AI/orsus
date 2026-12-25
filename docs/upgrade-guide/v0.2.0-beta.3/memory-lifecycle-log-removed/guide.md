---
kind: upgrade-guide
description: "The unimplemented memory lifecycle event query and its empty lists are removed from the memory service, the MCP fact history and the Memory page."
---

# The empty memory lifecycle log is removed

English | [中文](guide.zh.md)

## Change

No provider recorded memory lifecycle events, so every list of them was empty. `MemoryService.listLifecycleEvents`, the `MemoryLifecycleEvent` and `MemoryLifecycleQuery` types, the `lifecycleEvents` field of a fact history (including the MCP `history` result) and of the Memory page responses are removed. The per-client counts built on that log are removed too: `MemoryService.getClientAccessAnalytics`, the `MemoryClientAnalytics` type and the `clientAnalytics` field of the Memory page responses. Client read and write permissions are unchanged.

## Migration

1. Remove reads of `lifecycleEvents` and calls to `listLifecycleEvents`. Use the fact history's `versions`, and the engine's `listDeletionReceipts` for forgotten facts.
2. A provider that overrides `listLifecycleEvents` or `getClientAccessAnalytics` removes those methods.
