---
kind: upgrade-guide
description: "Memory Studio uses five task-oriented views while storage backends, PostgreSQL, and local model packs move to Settings -> Memory."
---

# Simplified Memory Studio and Settings -> Memory

English | [中文](guide.zh.md)

## Change

The Memory page (`@moonweaveai/orsus-experimental-client-ui-knowledge`) now organizes memory management into five focused views (`Facts`, `Entities`, `Procedures`, `History`, and `Health`) aligned directly with the `pipeline.v9` memory engine. Learned computer-use procedures appear under `Procedures` with their environment fingerprint and approval controls, `History` supports point-in-time (`asOf`) queries, and `Health` exposes diagnostics, backup creation, and tombstone-safe restore.

Storage backend selection (embedded SQLite vs opt-in PostgreSQL), connection testing, and local model pack downloads (`Off` / `Eco` / `Balanced`) now live in **Settings -> Memory** rather than inside the main Memory browsing tabs. Conversation-level `Remembered` and `Recalled` chips link straight into the matching fact detail panel in Memory.

Users with custom documentation bookmarks, automated UI selectors targeting removed Memory Studio storage tabs, or local overlays pointing at legacy Memory settings routes are affected.

## Migration

1. Open **Settings -> Memory** to configure embedded SQLite vs PostgreSQL (run **Test connection** before switching backends) and manage local embedding/reranker model packs.
2. Use the Memory page's five views (`Facts`, `Entities`, `Procedures`, `History`, `Health`) for daily browsing, fact correction, deletion with closure receipts, procedure approval, and backup health checks.
3. Update any custom UI automation or documentation links that referenced the old Memory settings tab inside Memory Studio to navigate to **Settings -> Memory** instead.
