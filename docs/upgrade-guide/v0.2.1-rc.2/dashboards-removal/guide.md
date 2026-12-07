---
kind: upgrade-guide
description: "The Dashboards page and its dashboardPage Remote namespace are removed; Goals link projects and Home reads counts from ctx.workMetrics."
---

# Dashboards are removed; goals link projects and share one metrics source

English | [中文](guide.zh.md)

## Change

The Dashboards page, its sidebar entry, and the `dashboardPage` Remote namespace (`list`, `pulse`, `get`, `create`, `save`, `edit`, `setTrashed`, `rewriteSummary`) are removed. The `DashboardsController` export, the dashboard types, and the `maxCards`, `maxTitleLength`, `maxSummaryLength`, `maxSources`, and `taskSampleLimit` settings of `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards` are removed; a loader config that still sets them fails validation.

`@moonweaveai/cantilune-space` no longer exports `parseDashboardDocument`, `serializeDashboardDocument`, `DashboardDocumentError`, `DASHBOARD_MEDIA_TYPE`, `DASHBOARD_TASK_STATUSES`, `DEFAULT_DASHBOARD_LIMITS`, or the `Dashboard*` types. The Space peer proof allowlist no longer lists `dashboardPage/*`, so a verified member proof no longer reaches those routes. The `dashboards` illustration variant of `@moonweaveai/cantilune-client-ui-primitives` is removed. The saved database view kind `dashboard` is unchanged.

Existing dashboards are ordinary Space content pages with the dashboard media type. They are not deleted and keep every revision, but no page renders them as dashboards. Read one through the Space page tree or its revision history.

New: `ctx.workMetrics.read(member)` returns pending decisions, overdue and upcoming tasks, running agents, and goal progress for one verified member; Goals shows the same counts. Objectives can list linked Space projects (`goalsPage` accepts `projectIds`), limited by the new `maxProjectsPerObjective` setting of `@moonweaveai/cantilune-experimental-objectives` (default 20). An earlier release that rewrites an objective stores it without its linked projects.

## Migration

1. Remove calls to `dashboardPage/*` and imports of the removed exports, types, and the `dashboards` illustration variant.
2. Delete `maxCards`, `maxTitleLength`, `maxSummaryLength`, `maxSources`, and `taskSampleLimit` from the plugin `config` in `cordis.yml`.
3. To keep a dashboard's content, copy the page text before archiving it. No stored data needs conversion.
4. Read counts from `ctx.workMetrics` instead of recomputing them. Do not edit goals with an earlier release if their project links must be kept.
