---
kind: upgrade-guide
description: "The Automation tasks page is now Automations and also lists rules; the separate `automations` main panel and its sidebar entry are removed."
---

# One Automations page replaces Automation tasks and the rule editor entry

English | [中文](guide.zh.md)

## Change

The Web sidebar had two entries: Automation tasks (main panel `schedules`) for scheduled tasks and Automations (main panel `automations`) for rule-based automations from the experimental `client-ui-goals-dashboards` plugin. The Schedule UI plugin now owns one entry, labeled Automations (自动化), whose page lists scheduled tasks and rules together with a type filter and one New menu. The experimental plugin registers no main panel or sidebar entry of its own; it registers its rules as a provider with the Schedule UI plugin's `scheduleAutomationRules` registry.

Who is affected: users of the `org-system-profile` or any composition that mounts `client-ui-goals-dashboards`; automation that targets the sidebar button named Automation tasks or the `automations` main panel id; compositions that mount `client-ui-goals-dashboards` without `client-ui-schedule`, which no longer show rules.

## Migration

1. Open Automations in the sidebar. Choose Rules in the type filter, or open New and choose Rule, where the rule editor used to open.
2. Update browser tests and scripts: the sidebar button is named Automations (自动化), and no `automations` main panel exists.
3. Keep `client-ui-schedule` enabled wherever `client-ui-goals-dashboards` is enabled.
4. Confirm by loading the page: the sidebar lists one Automations entry, and rules appear beside scheduled tasks.
