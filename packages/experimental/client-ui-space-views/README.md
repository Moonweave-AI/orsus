---
description: "Show Space saved views through per-kind renderers registered in a slot, draw list, board, gantt, workload, calendar, activity, and form views, and show an install notice for kinds no plugin renders."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

English | [中文](README.zh.md)

## Summary

This package occupies the Space database page's `space.database.view` slot and declares the keyed slot `space.view`. Renderers register by kind. The database page sends a registered view to that slot and shows an install notice for every other kind. List, board, gantt, workload, calendar, and activity each draw their saved layout. A form stores a title and selected fields for the signed-in member and runs only the automations the view lists. Member picker and avatar components are also exported.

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

Enable the package as a Web Client plugin and as a Host plugin. The Host serves `form/submit` on `ctx.form`. Every limit in the form section has a default. The browser half registers views without waiting for that service and reads `remote.form` when someone submits. The Space ledger decides which kinds can be saved: see [saved view kinds](../../workspace/space/README.md#saved-view-kinds).

### Register a renderer

A plugin renders one kind with `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)`. The component receives the selected view (`kind` and its typed `config`), the database's property definitions, its active rows with their active descendants in tree order, the stored cell values of those rows only, and an `onOpen` callback. It filters and groups rows itself from `config` and ignores a configured property reference that matches no definition, because removing a property leaves the stored `config` unchanged. The page draws only the view tabs above the renderer, so the renderer draws its own toolbar. The key is the stored kind, so a kind registered by a Host plugin through the Space view-kind registry is rendered the same way.

### Member picker

`MemberPicker` and `MemberAvatar` are exported from the Client entry. The picker takes the selectable humans and resident agents as `{ ref: SpaceMemberRef, name }` options, the current `SpaceMemberRef[]`, `multiple`, and `onChange`, and lists both kinds in one searchable `listbox`. Humans draw a circular avatar and agents a rounded-square avatar; selection and the emitted value follow one path for both kinds. The picker does not write the property: the caller serializes the value with `formatMemberValue` from `@moonweaveai/dsh-space/types`.

### List view

The `list` renderer registers under the key `list` with the `space-list` dictionary. Its lines are the database's rows, the same rows the table view shows, filtered by the view's `config.filter` (or the flat filter fields when the view has no `config`) and ordered by the flat sort field. Only lines near the viewport are rendered, in a fixed 40 px grid, so scrolling cost follows the viewport rather than the row count.

| Part | Behavior |
|---|---|
| Group by | Starts from `config.groupBy` (the flat group field without a `config`) and can be changed to the page status, the assignee, or any property from the toolbar. A reference to a removed property starts ungrouped. A group is a button that collapses its rows; the empty value forms the "No value" group. |
| Subtasks | A row with descendants has a disclosure button. `config.expandSubtasks` sets whether rows start expanded. Subtasks are indented and are not filtered or grouped. |
| Columns | `config.columns` sets the starting columns; without it the list shows the page status, every property, and the assignee when the view shows it, as the table does. References to removed properties are dropped. The Columns button opens a checklist of the status, the assignee, and all properties. |
| Inline status change | A `status` or `select` cell is a drop-down of the values already stored in that column, and a change calls the `onCell(pageId, propertyId, text, expectedText)` prop. While the call runs the control is disabled; a `false` result or a rejection keeps the stored value and shows an in-place notice. Without `onCell` the cells are read-only. The page status (`$status`) is derived from task execution and is never edited here. |
| Cell text | Computed as in the table: created time, last edited, short id, relations (row title), and `count` and `sum` rollups. People show the name from the optional `members` prop, or the stored id. |

Grouping, column, and collapse choices are kept in the open view only. They are not written back to the saved view, and switching views resets them.

### Board view

The `board` renderer registers under the key `board` with the `space-board` dictionary. It arranges database rows into status columns, with optional swimlane grouping by a secondary property or assignee member. Columns and cards use virtualization windowing so horizontal and vertical rendering costs follow viewport size rather than record volume.

| Part | Behavior |
|---|---|
| Columns | Derived from the configured `columnBy` status or select property, falling back to the first status or select property, or task status (`$status`). Empty values form an "Uncategorized" column. Dragging a card across columns updates its column property via `onCell`. |
| Swimlanes | Optional grouping configured by `swimlaneBy`. When set to `assignee` or a member property, rows group into collapsible swimlanes per member. An "Unassigned" swimlane collects unassigned cards. |
| WIP limits | Per-column limits configured in `config.wipLimits`. Exceeding a WIP limit displays an overflow visual indicator and warning badge on the column header. |
| Drag-and-drop assignment | Dragging a card onto a member avatar in the assignment shelf assigns that member to the card via `onCell`. Assigning a resident agent never starts execution automatically; the card displays an execution notice awaiting explicit user confirmation. |

### Gantt view

The `gantt` renderer registers under the key `gantt` with the `space-gantt` dictionary. Bars use the saved `config.start` and `config.due` properties. A bar requires a `YYYY-MM-DD` prefix on both values; other text stays on the row without a bar. Dependencies are finish-to-start. `config.dependencies` is `project-graph`, which reads the optional `blockedBy` prop, or a property whose cell text lists blocker page ids separated by commas. The critical path is the bars with zero slack after dependency cycles are dropped. A vertical line marks today. Dragging a bar moves its start and due by the same number of days. When the new dates break a finish-to-start link, the chart shows an in-place warning. Only rows near the viewport are rendered, and dependency curves are recomputed only when the rendered rows, zoom, or schedule change, so a 2,000-row schedule stays limited to the visible rows ([benchmark](../../../benchmarks/space-views/README.md)). A dependency that crosses those rows still draws its curve. A dragged bar stays at its new position while the save runs and returns to the stored dates when the save fails. Save and dependency notices sit above the schedule and do not scroll away. Bars set `touch-action: none` for touch dragging, and a cancelled pointer discards the drag. Each bar is a button in a grid cell described by a hint that names the arrow keys, which move it one day. The critical-path walk keeps its own stack, so a long dependency chain does not overflow the call stack. Bars carry a 1 px border so they reach 3:1 contrast against the schedule in light and dark themes. Zoom and “go to today” are icon buttons. The schedule scrolls inside the view.

| Part | Behavior |
|---|---|
| Bars | One row per database row, including descendants. Dated rows are ordered by start, due, title, then id. Undated rows follow them. |
| Dependencies | `project-graph` uses `blockedBy`, each page and the pages that block it. A property reference uses that cell. A removed property draws no arrows. Self-links and unknown ids are ignored. |
| Critical path | Inclusive durations feed a finish-to-start walk. Zero-slack bars use the accent fill. A cycle is reported and its back edge is omitted from that walk. |
| Today | The marker uses the optional `today` day number, or the viewer’s local date. The scale always includes that day. |
| Drag | The bar moves by whole days and calls optional `onCell` for the start and due properties. Without `onCell`, the chart warns and keeps the stored dates. A failed due write restores the previous start. If that restore fails, the notice says the start date was saved and the due date was not. |
| Window | Row height is 56 px. Rows outside the viewport plus a small overscan are not rendered. A dependency that crosses the viewport still draws its curve. |

### Workload view

The `workload` renderer registers under the key `workload` with the `space-workload` dictionary. It lists people by planned hours against weekly capacity and agents by daily budget use and by concurrency. `config.capacity` is `fixed` (one `hoursPerWeek` for everyone) or `property` (each person's own weekly hours, supplied by the host). `config.window` is `week` or `month`; the capacity is multiplied by the weeks the window spans, 1 for `week` and 4 for `month` unless the host passes `windowWeeks`. `config.members` keeps all members, humans, agents, or the selected member ids. A view whose configuration cannot be read shows a notice and no figures.

The page must supply the figures as props, because the database page passes none yet:

| Prop | Meaning |
|---|---|
| `people` | `{ id, name, plannedHours, capacityHours? }` for each human. `capacityHours` is weekly capacity and is read only for a `property` source. |
| `agents` | `{ id, name, budgetUsed, budgetLimit, running, maxConcurrency, unit? }` for each resident agent. A null limit means none is set. |
| `windowWeeks` | Optional weeks in the window. A value that is not a finite number above zero is ignored and the window default is used. |
| `loading`, `error`, `onRetry` | Load state. The error notice shows a Retry button only when `onRetry` is passed. Error takes precedence over loading. |

| Part | Behavior |
|---|---|
| Rows | People and agents are separate lists, ordered by use (highest first), then name and id. Rows without a limit follow. A limit of zero with use above zero ranks first and counts as over; zero use against a zero limit counts as within. An agent's use is the higher of its budget and concurrency ratios. |
| Meters | Each ratio is a `meter` with a name, a value text, and a visible percentage. The bar stops at 100% and the text keeps the real percentage. Over 100% adds the words "Over capacity" and an error-colored fill, so color is never the only signal. Against a zero limit the view shows the real figures and the words without a percentage. |
| States | An unreadable configuration, loading, error, and empty lists each show text in the view. |
| Layout | Rows are cards in a grid that wraps to one column at 390 px. There is no horizontal scroll. |

### Calendar view

The `calendar` renderer registers under the key `calendar` with the `space-calendar` dictionary. It draws database rows by a date property, and ritual occurrences the page supplies, in a month or week grid. `config.date` is one property id, or a `[start, end]` pair whose rows span every day between them; `config.colorBy` names a property whose text is shown as a label in the day list (no color is applied); `config.includeRituals` turns ritual occurrences on or off. A configuration that cannot be read, or a date property that no longer exists, shows a notice and no grid. The month or week range is a toolbar choice and is not saved.

The page must supply the data as props, because the database page passes none of them yet:

| Prop | Meaning |
|---|---|
| `occurrences` | `{ id, kind, title, at, circleName? }` for each ritual occurrence: `kind` is a ritual kind (`standup`, `weekly-review`, `monthly-objectives`, `sprint-planning`, `sprint-review`, `incident`, `retro`; another value draws the generic "Ritual" label) and `at` is the scheduled instant in epoch milliseconds, for example from the rituals schedule. Drawn only when `config.includeRituals` is true. The view does not import the rituals Host service. |
| `timeZone` | IANA zone that places each instant on a local day, formats ritual times as `HH:mm`, and decides today. Defaults to the viewer's browser zone. An unknown zone shows a notice and no grid. |
| `weekStart` | First column as an ISO weekday, 1 (Monday) to 7 (Sunday). Defaults to 1. Any other value shows a notice and no grid. |
| `now` | Current instant in epoch milliseconds, for the today marker. Defaults to the time the view mounted; pass it to move today across midnight. |
| `loading`, `error`, `onRetry` | Load state. The error notice shows a Retry button only when `onRetry` is passed. Error takes precedence over loading. |

| Part | Behavior |
|---|---|
| Dates | A row date is `YYYY-MM-DD` (with an optional `T` or space time without a zone) and is a calendar date in no zone. A timestamp with `Z` or an offset after a `T` or a space, and the created and last-edited property types, are placed on their local date in `timeZone`. Years before 0100 and after 9999 are not shown. A row with no valid start date is counted in a notice. An end date before the start, or one that does not parse, leaves the row on its start day. |
| Grid | Month and week views are `grid` elements with `row`, `columnheader`, and `gridcell` roles. Each day is one button with a roving tab stop: arrow keys move by day and week, Home and End to the week edges, Page Up and Page Down by month (by week in the week view). Moving past the visible month changes the month. Days outside the month are shown and navigable. |
| Day list | Activating a day (Enter, Space, or click) opens a list of everything on that day below the grid and moves focus to it; Escape or Close returns focus to the day. A month cell draws 3 items and a week cell 8, then "+N more" counts the rest, so the day button is the keyboard path to the full list. A row spanning several days appears on each of them, marked "cont." after its first day. |
| Rows and rituals | Ritual occurrences carry the word "Ritual" and their kind and `HH:mm` time; rows carry no such label and list as "Row" in the day list. A dashed border is an extra cue; text is the signal. |
| Today | The cell shows the word "Today" and `aria-current="date"`. |
| Caps | At most 20,000 rows plus occurrences are processed; a notice reports the number dropped; rows without a valid date are counted as undated, not dropped. A day lists at most 100 items and a notice gives the total. Only the visible range is bucketed. |
| Narrow containers | Below 520 px the grid is replaced by an agenda list of the days that have items, so a 390 px viewport needs no horizontal scroll. |
| States | An unreadable configuration, missing date property, unknown zone, invalid week start, loading, error, and an empty calendar each show text in the view. |

### Activity view

Choose **Activity** when adding a database view. The timeline lists Space activity the current viewer can read, newest first. Open an affected page from its row or choose **More** to load older entries. The new view starts with all actions and actors. Expand **Activity filters** to select actions and all actors, humans, agents, or specific Space members. **Save** applies the filters to the view. The filters are stored as `config.actions` and `config.actors`. The renderer passes them, and any host `openOrigin` handler, to the Space UI through `space.activity.timeline`. Agent rows with a resident-ledger origin show a “Why” item; rows without an origin show none.

### Form view

The `form` renderer registers under the key `form` with the `space-form` dictionary. Submitting creates a content page under the form's database with `createPage`, then stores each field with `setProperty`, both as the signed-in member. The controller does not call Space `submitForm`, and it does not pass a null actor or the host `owner` sentinel. Markup is stored and shown as plain text.

| Part | Behavior |
|---|---|
| Configuration | `null` means members only, a title, and no automations. Any other value must be exactly `{ fields, submitter, onSubmit }`. Duplicate saved ids are kept once, in order. An unusable configuration shows a notice and does not submit. A duplicate field in one submission is rejected. |
| Who may submit | `members` allows an active owner, admin, or member. `guests` and `public-link` also allow an active guest. `public-link` does not admit a caller who is not signed in. Space rechecks write permission on the database before creating the page. |
| Fields | Shown properties are text, number, select, multi-select, status, date, person, checkbox, url, email, phone, and member. Other configured ids, including `$` fields, formula, rollup, file, relation, and button, are counted and omitted. Person and member answers are plain text. Empty text is omitted. Tab, newline, and carriage return are allowed; other control characters are rejected. |
| Attempt | The browser keeps one request id until the response is fully saved or the title conflicts. The same id and the same title continue one page. A different title with that id conflicts and creates nothing new. A refusal before the page exists writes nothing. |
| Automations | After every accepted field is stored, the controller lists enabled native `form.submitted` rules whose scope contains the new page. It calls `ingest` only when every such rule is listed in `onSubmit`. Otherwise it skips ingest, and the notice says the automations did not run. The event id is `form:` plus the response page id, so two members who send the same request id get distinct automation events and a retry of one response is deduplicated. Trust is `untrusted`, and `data` carries only `formPageId`. An unknown ancestor, or a chain longer than `maxScopeDepth`, counts as in scope. |
| Failure | A field that is not stored, a cancellation after the page exists, or an automation error keeps the page and does not ingest. The entered text stays in the form. Submitting again uses the same request id, except after a title conflict, which starts a new id. |

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-space-views'
  config:
    maxTitleChars: 200
    maxFieldChars: 8000
    maxFields: 40
    maxAutomations: 10
    maxScopeDepth: 16
    maxSubmissionsPerWindow: 30
    submissionWindowMs: 60000
    maxConcurrentSubmissions: 3
```

| Field | Default | Meaning |
|---|---|---|
| `maxTitleChars` | 200 | Most characters in a title. The raw title and the trimmed title must both fit. At most 300, the Space page title limit. |
| `maxFieldChars` | 8000 | Most characters in one field before trim. |
| `maxFields` | 40 | Most configured fields, and most fields in one submission. |
| `maxAutomations` | 10 | Most automation ids stored on the form. |
| `maxScopeDepth` | 16 | Most ancestors walked while deciding whether a rule is in scope. |
| `maxSubmissionsPerWindow` | 30 | Most submissions one member may start in one window, retries included. |
| `submissionWindowMs` | 60000 | Length of that window in milliseconds. |
| `maxConcurrentSubmissions` | 3 | Most submissions one member may have running at once. |

`form/submit` is on the Space peer unary allowlist, so a verified member proof reaches the controller. A saved form whose field or automation list exceeds these limits is refused before a page is created. A member over the rate or concurrency limit is refused with `form/rate-limited` before any read or write, and the counters are kept in the Host process memory per Space and member.

### Install notice

A saved view routed to the slot whose kind has no registered renderer shows a notice in place of the view. The notice says that the view is unavailable and asks the user to install or enable a plugin that shows it from the Plugins page. The notice never edits the saved view, and the Space ledger refuses writes to a view whose kind has no registered validator.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its locale dictionary and one occupant of `space.database.view` through Cordis effects. The occupant declares the child slot `space.view` and renders it with the view's kind as the entry key and the install notice as the fallback. Disposing the plugin fiber removes both registrations.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Locale and slot registrations |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` slot declaration; owner props come from the database page |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | Dispatch by view kind |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | Notice for views without a renderer |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese notice and picker copy |
| [`src/member/MemberPicker.tsx`](src/member/MemberPicker.tsx) | Searchable picker of humans and resident agents |
| [`src/member/MemberAvatar.tsx`](src/member/MemberAvatar.tsx) | Circle (human) or rounded-square (agent) avatar |
| [`src/index.ts`](src/index.ts) | Host plugin that mounts the form controller on `ctx.form` |
| [`src/list/mount.ts`](src/list/mount.ts) | `registerListView`: `list` renderer and `space-list` dictionary |
| [`src/list/ListView.tsx`](src/list/ListView.tsx) | List grid, toolbar, windowing, and inline status editor |
| [`src/list/model.ts`](src/list/model.ts) | Pure settings, cell text, filter, sort, group, and subtask flattening |
| [`src/list/window.ts`](src/list/window.ts) | Fixed-height row windowing |
| [`src/list/locales.ts`](src/list/locales.ts) | English and Chinese list copy |
| [`src/board/mount.ts`](src/board/mount.ts) | `registerBoardView`: `board` renderer and `space-board` dictionary |
| [`src/board/BoardView.tsx`](src/board/BoardView.tsx) | Board columns, swimlanes, WIP overflow, drag-drop column change, member assign shelf |
| [`src/board/model.ts`](src/board/model.ts) | Pure board model: column derivation, swimlanes, member extraction, WIP check |
| [`src/board/window.ts`](src/board/window.ts) | Column and card virtualization windowing |
| [`src/board/locales.ts`](src/board/locales.ts) | English and Chinese board copy |
| [`src/gantt/mount.ts`](src/gantt/mount.ts) | `registerGanttView`: `gantt` renderer and `space-gantt` dictionary |
| [`src/gantt/GanttView.tsx`](src/gantt/GanttView.tsx) | Gantt rows, bars, today marker, drag, and dependency warning |
| [`src/gantt/model.ts`](src/gantt/model.ts) | Pure schedule: dates, blockers, critical path, and date writes |
| [`src/gantt/window.ts`](src/gantt/window.ts) | Row window, day scale, and dependency curves |
| [`src/gantt/locales.ts`](src/gantt/locales.ts) | English and Chinese Gantt copy |
| [`src/workload/mount.ts`](src/workload/mount.ts) | `registerWorkloadView`: `workload` renderer and `space-workload` dictionary |
| [`src/workload/WorkloadView.tsx`](src/workload/WorkloadView.tsx) | People and agent cards, meters, and loading, error, and empty states |
| [`src/workload/model.ts`](src/workload/model.ts) | Pure model: settings, capacity ratios, member filter, ordering, and number text |
| [`src/workload/locales.ts`](src/workload/locales.ts) | English and Chinese workload copy |
| [`src/calendar/mount.ts`](src/calendar/mount.ts) | `registerCalendarView`: `calendar` renderer and `space-calendar` dictionary |
| [`src/calendar/CalendarView.tsx`](src/calendar/CalendarView.tsx) | Month and week grids, day list, agenda fallback, and load states |
| [`src/calendar/model.ts`](src/calendar/model.ts) | Pure model: settings, time zone and week start, grids, items, caps, and day buckets |
| [`src/calendar/locales.ts`](src/calendar/locales.ts) | English and Chinese calendar copy |
| [`src/form/controller.ts`](src/form/controller.ts) | `form/submit`: member recheck, page, fields, and automation plan |
| [`src/form/failure.ts`](src/form/failure.ts) | Maps a Space failure to a form remote error |
| [`src/form/plan.ts`](src/form/plan.ts) | Scope walk and the `onSubmit` allowlist |
| [`src/form/model.ts`](src/form/model.ts) | Settings, writable fields, and submission checks |
| [`src/form/mount.ts`](src/form/mount.ts) | `registerFormView`; reads `remote.form` when the user submits |
| [`src/form/FormView.tsx`](src/form/FormView.tsx) | Form, notices, and answers kept until a full save |
| [`src/form/locales.ts`](src/form/locales.ts) | English and Chinese form copy |
| [`src/form/port.ts`](src/form/port.ts) | Client port `remote.form` |
| [`src/form/types.ts`](src/form/types.ts) | Wire types, published as the `./types` subpath |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Space ledger](../../workspace/space/README.md) — saved view kinds, validation, and the view-kind registry.
- [Space client](../../client/ui-space/README.md) — the shipped database page, which owns `space.database.view`.
- [Experimental packages](../README.md) — incubation status and publication policy.
- [Automations](../automations/README.md) — `form.submitted` rules a form may ingest.
- [Space peer authentication](../space-peer-auth/README.md) — the `form/submit` unary route.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Other view kinds** — a plugin-registered view shows the install notice until a renderer is installed.
- **Form editing** — the database page does not pass a callback that saves the view, so the form shows the stored policy and fields and does not edit them.
- **Project-graph blockers** — the database page does not yet pass `blockedBy`, so a Gantt whose `config.dependencies` is `project-graph` draws bars and the today marker only: no dependency arrows, critical path, or dependency warnings until the host supplies `blockedBy`. A Gantt whose `config.dependencies` names a property reads blockers from stored cell text and draws bars, the today marker, arrows, the critical path, and dependency warnings.
- **Reschedule writes** — the database page does not yet pass `onCell` to the Gantt either. Dragging a bar or pressing an arrow key calls optional `onCell`; without it the move shows the dependency warning or a read-only notice and does not change stored dates. Wiring `blockedBy` and `onCell` into the page is follow-up work outside this package.
- **List data from the page** — the slot owner props carry no member list or cell-saving callback yet, so `members` and `onCell` are optional: until the database page supplies them, people cells show stored ids and status cells are read-only.
- **Workload data from the page** — the slot owner props carry no hours, budget, or concurrency figures yet, so `people` and `agents` are optional props: until the database page supplies them, a workload view shows empty lists. `capacityHours` for a `property` source is read by the host, because the view config names no hours property.
- **Calendar data from the page** — the slot owner props carry no ritual occurrences, time zone, or week start yet, so `occurrences`, `timeZone`, and `weekStart` are optional props: until the database page supplies them a calendar shows dated rows only, in the viewer's browser zone, with weeks starting on Monday. The page must pass `occurrences` from the rituals schedule and decide the zone and week start; this package does not read the rituals Host service.
- **Calendar range and drag** — the month or week choice is not saved to the view, and a row cannot be rescheduled from the calendar.
- **Formulas** — a formula cell shows its stored expression, not its evaluated result.
- **List choices are not saved** — grouping, columns, and collapsed groups reset when the view changes or reloads.
- **Without this package** — the database page shows a generic notice for a view of a kind it cannot draw, and the saved view stays unchanged.
- **No provider names** — the notice does not name the plugin that renders a view; the user finds it on the Plugins page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
