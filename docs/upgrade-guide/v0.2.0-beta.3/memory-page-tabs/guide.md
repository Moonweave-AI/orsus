---
kind: upgrade-guide
description: "The Memory page opens on Summary; the memory list moves to #/memory/all, the map to #/memory/map, and MemoryGraphView is no longer exported."
---

# Memory page tabs and addresses

English | [中文](guide.zh.md)

## Change

The Memory page has four tabs with their own addresses: `#/memory` (Summary), `#/memory/all` (every memory), `#/memory/map`, and `#/memory/history`. `#/memory` previously opened the list. Earlier `#/memory/<view>` links to a view of the list, such as its entities or sources, still open that view.

`@moonweaveai/orsus-experimental-client-ui-knowledge` no longer exports `MemoryGraphView`, `MemoryGraphViewProps`, and `MemoryExplorerView`. The entity graph inside the memory list and its appearance settings were removed; the map shows names, memories and their relations.

## Migration

1. Change bookmarks, links, and browser tests that expect the list at `#/memory` to `#/memory/all`.
2. Remove imports of `MemoryGraphView`; link to `#/memory/map` instead of embedding the graph.
