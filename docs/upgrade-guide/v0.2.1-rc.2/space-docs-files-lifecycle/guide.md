---
kind: upgrade-guide
description: "Space SDK and remote surfaces change: new quote and databaseView blocks, memberCounts in space lists, duplicate-name refusal, and a new sweepTrash signature."
---

# Space documents gain quote and database-view blocks and a stricter space lifecycle

English | [中文](guide.zh.md)

## Change

- `ProseBlock` gains the `quote` and `databaseView` block types. Readers that switch exhaustively over block types must handle both.
- `SpaceListValue` gains `memberCounts`, so list consumers see member counts without extra calls.
- `createSpace` and rename now refuse a name that another space already uses, with the `space/duplicate-name` error.
- `sweepTrash` takes the retention window from the new trash-retention Config field instead of a caller argument.
- `space/changed` carries the reason `project-file-renamed` with old and new paths when a project file is renamed or moved.

Persisted Space data stays in storage domain `space` version 2: the new page `template` flag defaults to false and the `access_requests` table is additive, so no data migration is needed.

## Migration

1. Add `quote` and `databaseView` cases to every `switch` over `ProseBlock['type']`, or fall through to a documented default.
2. Read member counts from `SpaceListValue.memberCounts` instead of counting members per space.
3. Handle `space/duplicate-name` where `createSpace` or rename errors are reported.
4. Remove the retention argument from `sweepTrash` calls and set the trash-retention field in `cordis.yml` when 30 days is not wanted.
5. Treat `project-file-renamed` in `space/changed` listeners that cache project paths; update open paths from the old and new paths in the payload.
6. Confirm with `pnpm run typecheck` that no consumer still uses the old signatures.
