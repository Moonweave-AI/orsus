---
kind: upgrade-guide
description: "The Teams people page and the flat sidebar panel list are replaced by two navigation groups, hierarchical breadcrumbs, and Work sessions naming."
---

# Organization navigation replaces Teams people management

English | [中文](guide.zh.md)

## Change

The sidebar shows two groups, followed by Plugins. Workspace holds Home, Inbox, Messages (formerly Chat), Org and agents (formerly Org chart), Members & Agents and Workforce. Team features holds Projects & tasks, Planner, Goals, Automations and Dashboards. Empty groups are hidden, a group with one entry has a fixed header, and folded groups stay folded after a reload while the group with the open page stays open. Space, Files and Sessions follow in the same scrolling sidebar. The Session list and manager are now named Work sessions. The account menu opens Settings. In a narrow window the navigation opens as a drawer. On the Conversation, work-session, Plugins and Automations pages a hierarchical breadcrumb replaces the history bar, and right-sidebar tabs no longer enter that history. The right sidebar closes when a side peek or sheet takes the right side.

The Teams panel keeps its panel id `teams` and its projects and tasks, and is now titled Projects & tasks. Its People page, which edited human responsibilities and created, edited, and archived AI members, is removed, and so is the `saveHumanResponsibility` command on the Space panel injection. Organization data comes from the experimental `org`, `resident`, and `workforce` services. Existing Space team records are not changed or deleted; they are no longer shown or editable in the client. The Host `teams.*` Remote methods are unchanged; `teams.saveHuman` is API-only.

## Migration

1. Enable `@moonweaveai/dsh-experimental-org-system-profile` to get the organization pages; without it the sidebar lists only the pages whose plugins are mounted.
2. Hire residents through Workforce requisitions instead of creating AI members from the People page. Set human responsibilities by calling the API-only `teams.saveHuman` Remote method until an Organization replacement exists; the client has no screen for it.
3. Replace custom code that registers `sidebar.panellist` entries named `org-chart`, `org-residents`, `workforce`, or `teams` expecting a flat row; they now render inside Workspace or Team features. A `schedules` entry renders under Team features. An id outside the layout in `packages/client/ui-sidebar/src/client/navigation.ts` still renders as its own row after the grouped entries.
4. Confirm the migration: open the Web profile, open Projects & tasks, switch between its tabs, and return to the originating page from a detail view.
