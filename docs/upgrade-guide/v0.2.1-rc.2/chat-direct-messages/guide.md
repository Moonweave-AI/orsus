---
kind: upgrade-guide
description: "A person's direct message now reaches its agent without a mention, and Chat has one conversation per pair."
---

# Direct messages reach agents without a mention

English | [中文](guide.zh.md)

## Change

A message that a person posts in a direct message with an agent now targets that agent without a mention, through the same admission checks as a mention. With duties mounted, the agent receives it only when one of its `respond` duties with a `chat` trigger covers the conversation; otherwise the result is `skipped` with `no-route`. Delivery results can also be `skipped` with `unavailable`.

`ctx.spaceChat` adds `openDirect` and `directs`; other implementations of `SpaceChatService` must provide both. Requesting a `dm` channel through `chatPage/createChannel` returns the pair's current conversation instead of creating another. Existing duplicate conversations are kept, and the one with the newest message is current. `chatPage` adds `openDirect` and `workContext`, channel lists add `contacts` and a `kind` per conversation, and the chat plugin adds `workContextMessages` and `workContextMaxChars`.

## Migration

To let an agent answer direct messages under duties, give it a `respond` duty with a `chat` trigger that covers the direct message. Client allowlists must add `chatPage/openDirect` and `chatPage/workContext`. No stored data needs conversion.
