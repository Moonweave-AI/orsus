---
kind: upgrade-guide
description: "The Space Projects & tasks panel `teams`, its sidebar entry, and the `uiPlannerCalendar` hook of `@moonweaveai/cantilune-client-ui-space` are removed; Projects & tasks and Calendar now come from `@moonweaveai/cantilune-experimental-client-ui-work`."
---

# Projects & tasks and Calendar move to the work package

English | [中文](guide.zh.md)

## Change

The Space Work panel (main panel id `teams`, sidebar panel list entry `teams`) of `@moonweaveai/cantilune-client-ui-space` is removed with its list, board, dashboard, project form, project kickoff, project link, and task trash views. `@moonweaveai/cantilune-experimental-client-ui-work` provides Projects & tasks (panel id `work-projects`: list, board, timeline, peek, labels, CSV import and export, activity) and Calendar (panel id `work-calendar`: month, week, day, time blocks, ICS import).

The client action `uiSpaceNewTask(title?)` and `uiSpaceNewProject()` now select the `work-projects` panel instead of `teams`. They no longer open a creation form there. The `plannerCalendar` hook of `SpaceInjected` and the `PlannerCalendarView` type are removed, so a plugin that provides `uiPlannerCalendar` is no longer read by Space.

Tasks, projects, milestones, labels, and time blocks created in the removed panel are Space pages and Host records. They are not deleted and appear in the new pages.

## Migration

1. Replace `ctx.layout.selectPanel('teams')` with the `PROJECTS_PANEL` export (`work-projects`) of `@moonweaveai/cantilune-experimental-client-ui-work/client`.
2. Remove `plannerCalendar` reads and `PlannerCalendarView` imports; embed the work package Calendar panel instead.
3. Load `@moonweaveai/cantilune-experimental-client-ui-work` in profiles that show Projects & tasks.
4. Confirm: the sidebar shows Projects & tasks and Calendar, and opening each shows your existing tasks.
