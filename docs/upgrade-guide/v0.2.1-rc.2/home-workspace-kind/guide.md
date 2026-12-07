---
kind: upgrade-guide
description: "The home Remote namespace and HomeController are removed; Home is the home kind of the workspace domain, and the budgetNearPercent setting is gone."
---

# Home moves to the `home` workspace kind

English | [中文](guide.zh.md)

## Change

The `home` Remote namespace (`getToday`, `capture`, `undoCapture`, `updateTask`, `findDuplicate`, `setSections`, `markVisit`, `setChecklistDismissed`), the `HomeController` export, the Home view and request types of `@moonweaveai/cantilune-experimental-client-ui-home-inbox`, and the `home/*` entries of the `space-peer-auth` unary allowlist are removed. The package exports `HomeDomain`, `ctx.homeDomain`, and the `home` entity and action input types instead. The `workspace` Remote serves the kind and runs `capture`, `trashCapture`, `remindLater`, `wakeInbox`, `setHomeLayout`, `dismissOnboarding`, and `markAwaySeen`. The `workspace-domain` plugin is now required beside this plugin.

The Home page has new sections: Needs you, Today with a collapsed Later group, and Since you left. The Getting started checklist moves from the page to a sidebar pill. The page no longer shows the morning brief, the resident activity grid, or the task row menu, and the layout sections are now `needs`, `today`, and `away`; `setup` is gone. The `home.budgetNearPercent` setting is removed; remove it from `cordis.yml`. Stored member preferences keep their `home` field, and layout entries for sections that no longer exist are ignored.

## Migration

1. Mount `@moonweaveai/cantilune-experimental-workspace-domain` before this plugin.
2. Replace `remote.home.*` calls with `remote.workspace.act({ name, input })` and `remote.workspace.query({ kind: 'home' })`.
3. Replace `HomeController` with `HomeDomain`, and remove `home.budgetNearPercent` from plugin configuration.
4. Confirm that Home lists the member's waiting requests and tasks, that capture files a task, and that Undo moves it to the trash.
