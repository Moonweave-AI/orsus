---
kind: upgrade-guide
description: "In a Full Session, an agent working on a Space owner's or admin's own prompt no longer waits for approval of manager-only actions."
---

# Full mode runs manager-only actions for managers

English | [中文](guide.zh.md)

## Change

- In a Session in Full access, an agent applies a manager-only action at once when an owner or admin of the Space typed the turn's prompt at this Host. The activity records that person and the reason.
- In every other case the agent still waits, also when another member, a room, a schedule, or a parent agent asked for the work. A question forced by taint rules or computer use is still asked.

## Migration

1. To keep the wait, use an access mode other than Full.
