---
kind: upgrade-guide
description: "The Space chat page, the Inbox page and the inbox Remote are replaced by Messages and Inbox pages over the workspace store."
---

# Messages and Inbox replace the Space chat and Inbox pages

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-experimental-client-ui-space-chat` is removed. Its Web page, native run seats and `chatPage/*` Peer routes are gone; conversations now live on the Messages page of `client-ui-comms`. The Inbox page, its sidebar badge, side peek and decision toasts leave `client-ui-home-inbox`, together with the `inbox` Remote namespace and the `inbox/*` Peer routes. The Inbox page of `client-ui-comms` reads and settles the workspace `inbox` kind instead. Home decides open approvals through the same kind.

Native runs, agent steps, handoff pills and attachment chips of the old chat page are not yet part of Messages. The `channel-duty` end-to-end test and the Inbox segments of `org-remotes` were removed with the pages they drove.

## Migration

1. Remove `@moonweaveai/cantilune-experimental-client-ui-space-chat` from profile dependencies and `cordis.yml`; drop `inbox` from lists of mounted Remote namespaces.
2. Remove `chatPage/*` and `inbox/*` from any custom Peer route allowlist.
3. Enable `client-ui-comms` to get Messages and Inbox. Persisted Sessions and workspace data are unchanged.
