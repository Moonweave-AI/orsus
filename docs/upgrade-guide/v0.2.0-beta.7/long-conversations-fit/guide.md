---
kind: upgrade-guide
description: "Orsus fits the length of each answer to the space left in the model's window, asks for at most 32,768 tokens unless a length is chosen, and shortens a conversation up to three times."
---

# Choose the answer length for long work

English | [中文](guide.zh.md)

## Change

Orsus used to ask for the longest answer a model can give, whatever the length of the conversation. A model with a window of about a million tokens then refused a conversation of 735,205 tokens because the reserved answer did not fit. Now Orsus estimates the size of the request and asks only for what fits. When a model names an output limit but no length is chosen, Orsus asks for at most 32,768 tokens. When the model still says that the request is too long, Orsus shortens the answer length and tries again.

The setting `maxOverflowRetries` of the compaction plugin now defaults to 3 instead of 1, so that a very long conversation is summarised up to three times before the turn fails.

The recorded context display has a new state version, 9, with memory as a row of its own. Orsus builds it again from the Session; nothing has to be converted.

A connection from this computer now stays open for 150 missed signs of life (`websocketLocalMissedHeartbeats`) instead of sharing the limit of remote connections, so that a busy computer no longer looks disconnected.

## Migration

1. If you need answers longer than 32,768 tokens, set “Max output tokens” of that model in the model settings.
2. To keep a single attempt, set `maxOverflowRetries: 1` on the compaction plugin.
3. Continue your longest conversation and send a short message; it should be answered without the text “maximum context length”.
