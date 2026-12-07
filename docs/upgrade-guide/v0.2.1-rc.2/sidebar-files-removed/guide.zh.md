---
kind: upgrade-guide
description: "移除 @moonweaveai/cantilune-client-ui-sidebar-files 及其 sidebar.right.tab.files.actions 插槽，由文件页面替代。"
---

# 移除右侧边栏工作区文件树包

[English](guide.md) | 中文

## 变更

- 移除了 `@moonweaveai/cantilune-client-ui-sidebar-files`、其右侧边栏 `files` 标签页类型以及 `sidebar.right.tab.files.actions` 插槽。
- `@moonweaveai/cantilune-client-ui-open-in-app` 不再向 `sidebar.right.tab.files.actions` 注册，但保留会话头部与文档预览中的外部打开操作。

## 迁移

1. 从自定义 profile 中移除 `@moonweaveai/cantilune-client-ui-sidebar-files`，并删除指向 `sidebar.right.tab.files.actions` 的插槽注册。
2. 使用工作区文件页面（`@moonweaveai/cantilune-experimental-client-ui-files`）和文档预览标签页浏览与查看文件。
3. 确认打开会话时不再出现失效的右侧文件树标签页，且会话头部仍可使用“在应用中打开”。
