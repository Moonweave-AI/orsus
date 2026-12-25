---
kind: upgrade-guide
description: "Each Conversation has its own URL fragment, Back and Forward move between Sessions, and an address naming a Session that is not available shows a notice."
---

# Conversations have their own addresses

English | [中文](guide.zh.md)

## Change

The Conversation used the single fragment `#/session` whichever Session was open. The fragment now names what is shown:

- `#/session/open/<session id>` names a Session with messages.
- `#/session/empty/<workspace id>` names a new Session in a Workspace until its first message.

Opening another Session adds a browser history entry, so Back and Forward move between Sessions. Reloading or opening a link reopens the named Session. When the active Space does not list it, the page says so and does not open another Session.

`#/session` still opens the Conversation with the last used Session, and its address is then replaced. This affects bookmarks, scripts and tests that compare the fragment with `#/session`, and plugins that write Conversation fragments themselves.

## Migration

1. Where a script or test expects `#/session` exactly, compare the prefix `#/session` instead.
2. In a plugin, open a Session through `ctx.uiWorkspace.openSession(target)`; it updates the address. To show your own page for an unavailable Session, register `conversation.unavailable`.
3. To confirm, open two Sessions one after the other, press Back, and check that the first one is shown and that reloading keeps it.
