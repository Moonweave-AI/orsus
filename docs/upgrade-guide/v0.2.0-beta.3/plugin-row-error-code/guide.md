---
kind: upgrade-guide
description: "The `plugin` workspace entity now puts the refusal code in `error` and the plugin manager's text in the new `errorDetail` field."
---

# Plugin rows report a load failure as a code and a detail

English | [中文](guide.zh.md)

## Change

A bundle row of the `plugin` workspace entity that failed to load used to set `error` to the plugin manager's diagnostic text, or to the refusal code when there was no text. `error` is now always the refusal code, such as `not-bundle` or `operation-error`, and the diagnostic text is in the optional `errorDetail` field. This affects readers of `plugin` rows, including agents that query them and custom clients.

Only an owner or admin of the Space receives `errorDetail` from a read, with credentials hidden and the home directory written as `~`. Members, guests, agents and every patch carry `error` alone, so a reader that needs the text reads the row as a manager. The MCP connector list likewise hides credentials in `lastError`.

## Migration

1. Where a reader showed `error` as a message, translate the code and show `errorDetail` as supporting text.
2. Where a reader matched diagnostic text in `error`, match `errorDetail` instead.
