---
description: "Web Projects and Calendar pages on the workspace store: task list and project cards, week and month calendar, with create, delete, and undo."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-work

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

Mount the package in the Web profile after the workspace store. The organization profile mounts it. It has no configuration fields.

```yaml
- name: '@moonweaveai/cantilune-experimental-client-ui-work'
```

It adds the main panels `work-projects` and `work-calendar` with sidebar entries. The Planner calendar and the Space project pages keep their own panels until the migration replaces them.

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

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Workspace work](../workspace-work/README.md) — the Host kinds and actions these pages call.
- [Client workspace store](../client-workspace-store/README.md) — the cache the containers read.

<a id="model-experience"></a>
## Model Experience

None, as the pages register no model-facing input.

#### KV Cache effect

Independent; the package contributes nothing to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Partial port.** Board, timeline, import and export, saved views, task detail, and label editing are not ported. Dialogs are inline forms.
- **Parallel panels.** The Planner calendar and the Space project pages are not replaced yet.
- **Assignees.** Assignee avatars wait for the people kind.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
