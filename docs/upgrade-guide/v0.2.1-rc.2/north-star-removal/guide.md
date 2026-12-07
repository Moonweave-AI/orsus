---
kind: upgrade-guide
description: "The north star is removed from Goals, and objectives gain participants."
---

# Goals drop the north star and record participants

English | [中文](guide.zh.md)

## Change

The Goals page no longer shows or edits a north star. The `goalsPage/setNorthStar` Remote route, the `northStar` and `setNorthStar` members of `ctx.objectives`, and the `NorthStar`, `NewNorthStar`, and `MAX_STATEMENT_CHARS` exports of `@moonweaveai/cantilune-experimental-objectives` are removed. A stored north star stays in the `north_stars` table of the `objective` domain; nothing reads or changes it.

Objectives can list participants besides their owner. The new `maxParticipantsPerObjective` setting of the objectives plugin defaults to 50. An earlier release that rewrites an objective stores it without its participants.

## Migration

Remove calls to the removed route, service members, and exports. To show the former aim, state it as an objective. No stored data needs conversion. Do not edit goals with an earlier release if their participant lists must be kept.
