---
kind: upgrade-guide
description: "The Teams people page and the flat sidebar panel list are replaced by the Organization group and a 7:13 sidebar split."
---

# Organization navigation replaces Teams people management

English | [中文](guide.zh.md)

## Change

The sidebar now shows a small grouped navigation: Home, Inbox, Planner, Chat, and Automations as rows, and Organization (Org chart, Residents, Workforce), Work (Projects & tasks, Scheduled tasks), and Insights (Goals, Signals, Dashboards) as collapsible groups. The navigation and the workspace and session list split the sidebar height 7:13; the navigation scrolls inside its share.

The Teams panel keeps its panel id `teams` and its projects and tasks, and is now titled Projects & tasks. Its People page, which edited human responsibilities and created, edited, and archived AI members, is removed, and so is the `saveHumanResponsibility` command on the Space panel injection. Organization data comes from the experimental `org`, `resident`, and `workforce` services. Existing Space team records are not changed or deleted; they are no longer shown or editable in the client. The Host `teams.*` Remote methods are unchanged.

## Migration

1. Enable `@moonweaveai/dsh-experimental-org-system-profile` to get the Organization group; without it the sidebar shows Work and Plugins only.
2. Hire residents through Workforce requisitions instead of creating AI members from the People page. Set human responsibilities through `teams.saveHuman` until an Organization replacement exists.
3. Replace custom code that registers `sidebar.panellist` entries named `org-chart`, `org-residents`, `workforce`, `teams`, or `schedules` expecting a flat row; they now render inside their group. An id outside the layout in `packages/client/ui-sidebar/src/client/navigation.ts` still renders as its own row after the grouped entries.
4. Confirm the migration: open the Web profile, check the three groups, and check that Projects & tasks lists the same projects and tasks as before.
