---
kind: upgrade-guide
description: "空间聊天页、收件箱页和 inbox Remote 由基于工作区存储的消息页与收件箱页取代。"
---

# 消息页与收件箱页取代空间聊天页和收件箱页

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-experimental-client-ui-space-chat` 已移除。其 Web 页面、原生运行席位和 `chatPage/*` Peer 路由一并移除；会话改由 `client-ui-comms` 的消息页承载。收件箱页面、侧边栏角标、侧边预览和决定提示从 `client-ui-home-inbox` 中移出，`inbox` Remote 命名空间和 `inbox/*` Peer 路由也一并移除。`client-ui-comms` 的收件箱页改为读取并处理工作区 `inbox` 类型，首页也通过同一类型处理待批准事项。

旧聊天页的原生运行、智能体步骤、移交标记和附件标签尚未进入消息页。`channel-duty` 端到端测试和 `org-remotes` 中的收件箱片段随其所驱动的页面一并移除。

## 迁移

1. 从配置档依赖和 `cordis.yml` 中移除 `@moonweaveai/cantilune-experimental-client-ui-space-chat`；从已挂载 Remote 命名空间列表中去掉 `inbox`。
2. 从自定义 Peer 路由允许列表中移除 `chatPage/*` 和 `inbox/*`。
3. 启用 `client-ui-comms` 以获得消息页和收件箱页。已持久化的会话和工作区数据不变。
