---
kind: upgrade-guide
description: Unchanged formal-plan writes and repeated activation no longer advance plan revisions.
---

# Unchanged formal plans

English | [中文](guide.zh.md)

## Change

`SpaceRegistry.applyPlan`, its remote consumers, and native project/task plan tools retain the current content version and revision when submitted plan content is unchanged. Repeating activation with an active plan and no draft also retains its revision. Schema defaults, object-property order, dependency order, and mapped-task order do not create content changes. Phase, milestone, and task-blueprint order remain significant. Existing immutable history and acceptance records are preserved.

Teams shows current project tasks, milestones, and dependencies in relationship and timeline views. It no longer displays a separate formal-plan version-history panel.

## Migration

1. Use the returned plan revision for subsequent writes instead of assuming that every successful request increments it. Keep a unique request ID per new operation; replaying a request with different arguments still fails.
2. If `create_draft` returns `draftVersion: null`, the submitted contents already match the active plan. Continue using that active version. `revise_draft` still requires a current draft, and every new request still checks the expected revision and permissions.
3. Confirm that saving an unchanged active plan retains its version, revision, and milestone acceptance. Saving changed contents creates a draft that must be activated before it replaces the current project view. No data migration is required.
