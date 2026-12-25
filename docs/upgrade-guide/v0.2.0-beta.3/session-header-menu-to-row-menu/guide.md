---
kind: upgrade-guide
description: "The Conversation header's Session \"...\" menu and its `conversation.session.header.menu.item` slot are removed; Session actions and contributions use the Session row menu."
---

# Session header menu entries move to the Session row menu

English | [中文](guide.zh.md)

## Change

The Conversation header previously ended its utilities with a Session "..." menu registered by [ui-workspace](../../../../packages/client/ui-workspace/README.md) as `workspace.session-menu`. It repeated the Session row's pin, rename, fork, archive, Session ID and delete actions, and hosted plugin rows contributed to `conversation.session.header.menu.item`. The header now ends with Summary, Assistant and the right-panel toggle. The title still renames the Session in place.

The `conversation.session.header.menu.item` slot, the `ConversationHeaderMenuItemOwnerProps`, `ConversationHeaderMenuOpenState` and `UseConversationHeaderMenuOpenState` types of `@moonweaveai/orsus-client-ui-conversation/client`, and `ConversationSessionMenu` of ui-workspace are removed. [session-log-export](../../../../packages/session-query/session-log-export/README.md) adds its Download and Feedback rows to `sidebar.workspaces.session.menu.item`, the menu of each Session row in the Workspace sidebar.

This affects users who opened Session actions from the header, and plugins that register into `conversation.session.header.menu.item` or import the removed types.

## Migration

1. Open Session actions from the Session row's "..." menu in the Workspace sidebar, or rename by clicking the header title.
2. In a plugin, register header menu rows into `sidebar.workspaces.session.menu.item` instead, add `import type {} from '@moonweaveai/orsus-client-ui-workspace/client'` for its declaration, and read `sessionId`, `displayTitle` and `useMenuOpenState` from the row's props.
3. Replace `UseConversationHeaderMenuOpenState` with ui-workspace's `UseMenuOpenState`.
4. To confirm, open a Session row's menu and check that your row appears there, and that the Conversation header shows no "..." button.
