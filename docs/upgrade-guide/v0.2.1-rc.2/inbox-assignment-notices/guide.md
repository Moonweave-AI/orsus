---
kind: upgrade-guide
description: "Task assignment notices are addressed to the new owner, Inbox shows read notices as done and never cuts open decisions, and the Home today response changes its due-work fields."
---

# Inbox assignment notices and due work

English | [中文](guide.zh.md)

## Change

- Creating, handing off, or reassigning a task for a human owner stores an assignment notice addressed to that owner. Previously creation stored an unaddressed Space notice and a handoff stored none. Reassignment archives the previous owner's open assignment notice. An owner who makes the assignment is not notified when the write identifies them.
- Inbox lists notices addressed to the member. A notice already read or archived appears under Done; an unread one, including an old one, is open.
- Failed automation runs raise Inbox alerts. While an alert is open, later failures with the same rule revision and cause within one `failureAlertWindowMinutes` window of the `automations` config (default 1440) add no alert.
- `home.inboxScanLimit` no longer cuts open items. It bounds the other Inbox rows around the open decisions, which are all returned, and Home's search for the latest brief.
- Remote clients of `home.getToday` receive `due: { candidates, windowHours, limit }` instead of `dueTasks` and `dueWeek`, and apply the window in their own time zone. `inbox.list` also returns `viewer`, and `inbox.decide` accepts it and refuses a different signed-in member with `inbox/identity-changed`.

## Migration

1. If a client reads `home.getToday`, compute overdue, listed and weekly due tasks from `due.candidates`. `dueWork` in `packages/experimental/client-ui-home-inbox/src/home/model.ts` shows the rules: a midnight-UTC value is a calendar date in the viewer's time zone.
2. To change how often one failing rule can alert, set `failureAlertWindowMinutes` in the `automations` plugin config.
3. If `home.inboxScanLimit` was lowered to bound the open queue, remove that expectation. No stored data needs conversion.

Confirm by assigning a task to another member and signing in as that member: Inbox lists the assignment under All open.
