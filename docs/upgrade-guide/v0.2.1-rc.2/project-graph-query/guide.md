---
kind: upgrade-guide
description: Project graph queries now return the shared typed projection with changed edge directions and pagination fields.
---

# Project Graph query results

English | [中文](guide.zh.md)

## Change

`canti_project_query` with `view: graph` returns the shared Project Graph protocol. Scripted consumers of the previous node kinds, edge fields, cursors and top-level plan version fields must update. Existing stored projects, plans and task acceptances remain authoritative.

## Migration

1. Load `@moonweaveai/cantilune-project-graph` before `space-controller` in custom profiles. Shipped Desktop and Web profiles already include it.
2. Prefer `project_graph_overview`, `project_graph_expand`, `project_graph_inspect`, `project_graph_path` and `project_graph_changes`. Supply the actual `spaceId` and `projectId`; do not reuse old cursors.
3. Read plan versions from `summary`, exact data references from node `reference`, and relations from `source`, `target`, `kind` and `details`. `DEPENDS_ON` points from dependent to prerequisite. Merge repeated nodes by `id` across pages.
4. Use `maxBytes` for new queries. Legacy `maxChars` supplies a conservative UTF-8 byte limit. Read `truncated` and `nextCursor`; refresh on stale cursors or `requiresRefresh`.
5. Verify a bounded query displays connected nodes, a source edit changes `graphRevision`, and revoked content disappears. A graph revision is never a business mutation precondition.
