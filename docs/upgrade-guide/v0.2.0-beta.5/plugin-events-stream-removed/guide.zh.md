---
kind: upgrade-guide
description: "/plugins/events 事件流已移除，运行中的 Host 仅在被要求时监视客户端 bundle。"
---

# 停止读取插件事件流

[English](guide.md) | 中文

## 变更

此前，`orsus web` 在 `/plugins/events` 提供服务器推送事件流，并且每秒两次检查所有客户端 bundle。现在，已打开的页面经已有的 Connection 套接字接收插件变更，当前图由需要认证的 `GET /api/plugins/graph` 路由回答。只有 `client-hmr` 设置了 `watch: true` 时才监视 bundle 文件；Web 组合在 `ORSUS_DEV_CLIENT_WATCH=1` 时开启它，`pnpm run dev:web` 会设置该变量。`pollIntervalMs` 不再默认为 500，且只在开启 `watch` 时生效。

## 迁移

1. 把读取 `/plugins/events` 的代码改为读取 `/api/plugins/graph`。
2. 如果你在自行启动的 Host 旁重建客户端插件，请带 `ORSUS_DEV_CLIENT_WATCH=1` 启动。若文件系统不投递变更事件，请在 `client-hmr` 上添加 `pollIntervalMs`。
3. 重建一个插件并确认已打开的页面重载了它，以作验证。
