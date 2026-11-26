---
kind: upgrade-guide
description: "A person's direct message now reaches its agent without a mention, and Chat has one conversation per pair."
---

# Direct messages reach agents without a mention

English | [中文](guide.zh.md)

## Change

A message that a person posts in a direct message with an agent now targets that agent without a mention. With duties mounted, it goes through the new duty direct-message route, which needs no `respond` duty and applies resident state, workforce admission, pause, freeze, thread, and rate checks; duty cooldowns, triage, and trial assignment do not apply, and quiet hours refuse it without a retry. Delivery results can also be `skipped` with `unavailable`, and the quiet-hours result carries the end time in epoch milliseconds as `until`.

`ctx.duties` adds `deliverDirectMessage` and the `directMessagesPerDay` setting (default 200). Ledger decisions of the route carry `route: 'direct-message'` and no `dutyId`; `ledger()` returns them only with `directMessages: true`, which the watchdog queries and the Home activation counts set. The `duty_ledger` store moves to version 3, which opens version 1 and 2 stores; an earlier release cannot open a version 3 store.

`ctx.spaceChat` adds `openDirect` and `directs`; other implementations of `SpaceChatService` must provide both. Requesting a `dm` channel through `chatPage/createChannel` returns the pair's current conversation instead of creating another. Existing duplicate conversations are kept, and the one with the newest message is current. `chatPage` adds `openDirect` and `workContext`, channel lists add `contacts` and a `kind` per conversation, and the chat plugin adds `workContextMessages` and `workContextMaxChars`.

## Migration

An agent whose DM handling relied on a `respond` duty's cooldown, triage, or procedure now receives each message directly. Other implementations of `DutyService` must add `deliverDirectMessage`, and code that reads `ledger` decisions must accept a missing `dutyId`. Client allowlists must add `chatPage/openDirect` and `chatPage/workContext`. Stored data converts when the new release opens it.
