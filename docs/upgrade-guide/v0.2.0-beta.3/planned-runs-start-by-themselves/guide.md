---
kind: upgrade-guide
description: "Planned agent runs on the calendar start by themselves, orderTasks stores a queue order, and setDocMeta refuses unknown projects and goals."
---

# Planned agent runs start by themselves

English | [中文](guide.zh.md)

## Change

A calendar entry of kind `run` now starts its agent at the planned time. Earlier it stayed a plan until a person pressed Run now. This also applies to planned entries saved before this version whose time is still to come. A run that could not start, or whose time passed while Orsus was closed, is reported in the Inbox of the member who planned it.

A new `run` entry whose time has passed is refused on the Calendar page. `startRun` accepts `block` and answers `run.already-started` for an entry that already has a run, and `run.agent-unavailable` for a paused or archived agent.

`setDocMeta` refuses a project or goal that does not exist in the Space. Earlier it stored the unknown id.

## Migration

1. Look through the planned agent runs on the calendar and delete those that must not start.
2. To plan work without starting it, use a task with a due date or an entry of kind `focus`.
3. To change how late a run may start, set `plannedRunLateMinutes` of `@moonweaveai/orsus-experimental-workspace-work`; the default is 30.
4. Pass ids of existing projects and goals to `setDocMeta`.
