---
kind: upgrade-guide
description: "会话工作台的 HTTP 路由 /api/workbench.proxy 已移除。"
---

# `/api/workbench.proxy` 路由已移除

[English](guide.md) | 中文

## 变更

会话工作台曾通过 `/api/workbench.proxy` 在 Orsus 自身来源下提供外部页面，使这些页面获得应用的访问权限。该路由已移除。请求它的脚本或插件现在会收到未知路由的响应。

## 迁移

1. 在[侧边栏浏览器](../../../../packages/client/ui-sidebar-browser/README.zh.md)中直接打开页面，或在自己的代码中加载其地址。
2. 确认自己的文件中不再包含 `workbench.proxy`。
