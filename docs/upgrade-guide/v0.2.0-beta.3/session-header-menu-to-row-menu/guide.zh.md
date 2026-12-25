---
kind: upgrade-guide
description: "对话标题栏的 Session「...」菜单及其 `conversation.session.header.menu.item` 槽位已移除；Session 操作与贡献项改用 Session 行菜单。"
---

# Session 标题栏菜单项移到 Session 行菜单

[English](guide.md) | 中文

## 变更

对话标题栏以前在工具组末尾显示一个 Session「...」菜单，由 [ui-workspace](../../../../packages/client/ui-workspace/README.zh.md) 以 `workspace.session-menu` 注册。它重复了 Session 行的置顶、重命名、分叉、归档、Session ID 和删除操作，并承载插件贡献到 `conversation.session.header.menu.item` 的行。现在标题栏以摘要、助手和右侧面板开关结尾。点击标题仍可就地重命名 Session。

`conversation.session.header.menu.item` 槽位、`@moonweaveai/orsus-client-ui-conversation/client` 的 `ConversationHeaderMenuItemOwnerProps`、`ConversationHeaderMenuOpenState` 和 `UseConversationHeaderMenuOpenState` 类型，以及 ui-workspace 的 `ConversationSessionMenu` 均已移除。[session-log-export](../../../../packages/session-query/session-log-export/README.zh.md) 把下载与反馈两行加到 `sidebar.workspaces.session.menu.item`，即工作区侧边栏中每个 Session 行的菜单。

这会影响从标题栏打开 Session 操作的用户，以及注册到 `conversation.session.header.menu.item` 或导入已移除类型的插件。

## 迁移

1. 从工作区侧边栏中 Session 行的「...」菜单打开 Session 操作，或点击标题栏中的标题进行重命名。
2. 在插件中，把标题栏菜单行改为注册到 `sidebar.workspaces.session.menu.item`，并添加 `import type {} from '@moonweaveai/orsus-client-ui-workspace/client'` 以获得其声明；从行的 props 读取 `sessionId`、`displayTitle` 和 `useMenuOpenState`。
3. 用 ui-workspace 的 `UseMenuOpenState` 替换 `UseConversationHeaderMenuOpenState`。
4. 验证方法：打开某个 Session 行的菜单，确认你的行出现在其中，并确认对话标题栏不显示「...」按钮。
