---
kind: upgrade-guide
description: "sidebar-files 客户端插件不再提供 ctx.spaceFiles 或空间文件面板。"
---

# 空间文件面板移至空间界面

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-client-ui-sidebar-files` 不再提供 `ctx.spaceFiles` 客户端服务，也不再注册其空间文件面板。其 `/client` 入口不再导出 `SpaceFilesScope` 和 `SpaceFilesSource` 类型。空间文件现在由 `@moonweaveai/cantilune-client-ui-space` 负责，它注册 `space-files` 面板，通过 `#/files` 打开。没有可接收空间文件来源的替代服务。会话文件面板不受影响。

## 迁移

1. 移除 `spaceFiles` 的 `inject` 项、所有 `ctx.spaceFiles` 调用，以及对 `SpaceFilesScope` 和 `SpaceFilesSource` 的导入。
2. 在需要空间文件的组合中加入 `@moonweaveai/cantilune-client-ui-space`。移除自行提供文件来源的代码，改为将文件夹作为关联项目挂载到空间。
3. 对客户端插件做类型检查，然后打开 `#/files`，确认关联文件夹已列出。
