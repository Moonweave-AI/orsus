---
kind: upgrade-guide
description: "The Teams people page and the flat sidebar panel list are replaced by grouped navigation and a single scrolling sidebar."
---

# Organization navigation replaces Teams people management

English | [中文](guide.zh.md)

## Change

The sidebar groups Home, Inbox, Planner and Chat under Personal. Organization holds the organization chart, Members & Agents and Workforce. Work opens Projects & tasks, Automation groups Goals and Automations, and Insights groups Signals and Dashboards. Space, Files and Sessions follow in the same scrolling sidebar. The account menu opens Settings. In a narrow window the navigation opens as a drawer.

The Teams panel keeps its panel id `teams` and its projects and tasks, and is now titled Projects & tasks. Its People page, which edited human responsibilities and created, edited, and archived AI members, is removed, and so is the `saveHumanResponsibility` command on the Space panel injection. Organization data comes from the experimental `org`, `resident`, and `workforce` services. The Work group appears only when the Space plugin is mounted, because Projects & tasks is registered by Space. Existing Space team records are not changed or deleted; they are no longer shown or editable in the client. The Host `teams.*` Remote methods are unchanged; `teams.saveHuman` is API-only and has no client surface.

## Migration

1. Enable `@moonweaveai/dsh-experimental-org-system-profile` to get the Organization group; without it the sidebar shows Automations and Plugins, plus Work when Space is mounted.
2. Hire residents through Workforce requisitions instead of creating AI members from the People page. Set human responsibilities by calling the API-only `teams.saveHuman` Remote method until an Organization replacement exists; the client has no screen for it.
3. Replace custom code that registers `sidebar.panellist` entries named `org-chart`, `org-residents`, `workforce`, or `teams` expecting a flat row; they now render inside their group. A `schedules` entry renders under Automation. An id outside the layout in `packages/client/ui-sidebar/src/client/navigation.ts` still renders as its own row after the grouped entries.
4. Confirm the migration: open the Web profile, open Projects & tasks, switch between its tabs, and return to the originating page from a detail view.
