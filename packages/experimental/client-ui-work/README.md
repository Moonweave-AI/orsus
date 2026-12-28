---
description: "Web Projects and Calendar pages on the workspace store: task list and project cards, week and month calendar, with create, delete, and undo."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-work

English | [中文](README.zh.md)

## Summary

The Projects page lists tasks by status and shows project cards. The Calendar page shows a week or month grid of time blocks, due tasks, and milestones. Both pages read the `project`, `task`, `milestone`, and `block` kinds from the workspace store and run the work actions through it, with an undo notice after each change. The pages are prop-driven components; a container per page reads the store.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

A task with only a start or due date occupies that day on the timeline. The calendar and its mini calendar share one date. Layer colors identify entries in each grid. Selecting an entry opens a preview with actions for that entry. Narrow project headers reserve room for the shell controls. Empty calendars keep the grid available. Select a date to see its agenda, or choose a time slot or **New** to start scheduling.

When the Host returns a Session id for a run, the task panel opens that exact conversation without reassigning its agent or sending the task again.

Mount the package in the Web profile after the workspace store. The organization profile mounts it. It has no configuration fields.

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-work'
```

Empty Tasks and Projects tabs show a short heading. Use the toolbar to create an item. When a search or filter hides all results, use Clear filters to restore the list.

Projects & tasks has four tabs with shareable URLs. Tasks uses `#/projects`, Projects uses `#/projects/overview`, Goals uses `#/projects/goals`, and Calendar uses `#/projects/calendar`. Saved `#/goals` and `#/calendar` links open the corresponding tab in the same workspace. Reload and browser history restore the tab from the URL. A task opens in the side peek from `#/projects/<task id>` or `#/projects/task/<task id>`. A task's "Detail options" menu offers labels, link copy, duplicate, cancel and delete. The task panel lists the recorded changes of its task under Activity, after the comments. The task panel keeps showing an approval that is still waiting on the task's agent session, also after a Host restart stops the run that asked for it. People without edit access cannot use the list's New task row.

The Calendar's people filter offers Unassigned and the active members and agents. The Calendar's to-schedule tray opens pinned beside the grid, and choosing Open task from a preview opens the workspace side column. A window the Host binds to no Space member shows a no-access notice with a sign-in action on both pages. A CSV or JSON export writes member and project ids and label names; an import resolves ids before names, so exported owner, labels, and due date survive the round trip. The importer refuses rows whose status is done or canceled.

A new change withdraws the earlier Undo notice. Text in blur-saving fields is stored if the field closes without losing focus first; Escape discards it. CSV export prefixes `'` to formula-like text and import removes it.

A task list with more than 60 tasks, and a board column with more than 20 cards, draw only the rows near the window. Keyboard movement, the dragged card and each row's position for screen readers cover the whole list.

The board reads counts and one page of each open column from the Host `work_task_board` kind, which applies every filter and the search, so it does not load the task list. A column that fails to load says so and waits for Retry. Changes that arrive close together share one refresh, which reads only the columns whose cards changed; a card a person moves shows its new column at once and returns with the reason if the Host refuses. Export, the trash, labels, milestones, import and delete read the whole list first and show that they are reading it, and so does the task drawer before it shows relations. Columns fold to a strip remembered per person and board, and a done column with 20 or more cards starts folded.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/client/projects/Projects.tsx`](src/client/projects/Projects.tsx), [`src/client/calendar/Calendar.tsx`](src/client/calendar/Calendar.tsx) | Prop-driven pages with Loading, Empty, Error, and Data states |
| [`src/client/containers.tsx`](src/client/containers.tsx) | Reads the store, runs actions, and builds undo notices |
| [`src/client/model.ts`](src/client/model.ts) | Day arithmetic, grouping, and block recurrence |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese dictionaries |

Days are UTC epoch days, so a block shows on the same day for every viewer.

For a Space viewer (`spaceRole` `guest`), which the Host refuses to let change anything, both pages show a view-only banner and disable editing; a task row keeps opening the task and copying its link, and offers no run start, duplicate, delete, selection or property picker. While the change stream reconnects or is closed they show an offline banner with a retry button; changes are not queued.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Workspace work](../workspace-work/README.md) — the Host kinds and actions these pages call.
- [Client workspace store](../client-workspace-store/README.md) — the cache the containers read.

<a id="model-experience"></a>
## Model Experience

The pages register no model-facing input. The Host half registers the read-only `work_task_board` kind, so its name appears in the registered entity kinds that the workspace tools' system prompt section lists.

#### KV Cache effect

The package adds one kind name to that list, which stays the same between requests of a running Host.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Parallel panels.** The Planner calendar and the Space project pages are not replaced yet.
- **Assignees.** Assignee avatars wait for the people kind.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
