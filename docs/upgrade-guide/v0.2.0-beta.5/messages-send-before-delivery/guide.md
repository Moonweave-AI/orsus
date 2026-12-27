---
kind: upgrade-guide
description: "sendMessage now answers once the message is stored, and delivery failures appear in the conversation round instead of the result."
---

# Read delivery failures from the round

English | [中文](guide.zh.md)

## Change

Before, `sendMessage` and `replyMessage` could wait for planning, memory recall and delivery, and reported delivery failures in their result. Now they store the message and answer at once. An agent that could not start is a `failed` entry (reason `start-failed`, text in `detail`) in `floorQueue.agents` of the conversation’s `group` entity. Both actions accept `requestId` (1 to 128 characters): a retry with the same value stores no second message. A message that mentions a person and more than 16 agents is refused with `collab.too-many-agents`.

## Migration

1. Programs that call `workspace/act`: do not take a successful result as proof that agents started.
2. Watch `floorQueue.agents` for `failed`, `stopped` and `interrupted`.
3. Send a `requestId` and reuse it when you retry.
4. Verify by repeating one send with the same `requestId`: the conversation holds one message.
