---
description: "Session 右侧栏工作台：Start 启动器、Git Review、工作区文件编辑器和并行 Side Question 对话。"
kind: "package-reference"
---

# `@moonweaveai/cantilune-experimental-client-ui-session-workbench`

[English](README.md) | 中文

## 概述

双端（Host 与 Client）实验插件，在现有 `Terminal` 和 `Browser` 标签旁提供 Session 右侧栏工作台（`Start`、`Review`、`Open File` 和 `Side Question`）。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### Host HTTP 路由

所有路由都注册在 `ctx.connection.fetch.register` 上，并要求已认证的请求。所有文件系统和 Git 操作都严格将目标路径限制在 Session 已解析的工作区 `cwd` 内。

- `POST /api/workbench.file`：在 `cwd` 内执行 UTF-8 `write`、`create`、`mkdir` 和 `delete`。绑定到隔离环境的 Session 通过环境的 helper 连接执行 `write` 和 `create`，`mkdir` 和 `delete` 返回 501。
- `GET /api/workbench.environment?sessionId=...`：Session 的 Agent 所绑定的环境（id、提供者、操作系统、工作区路径、用户终端运行位置和支持的文件操作）；Host 世界返回 `environment: null`。已绑定但租约已结束的 Agent，以及日志或常驻者章程指明隔离环境但没有存活 Agent 或绑定的 Session，返回 503 和代码 `environment-not-running`；文件和终端标签随后显示环境未运行，不会列出 Host 文件。
- `GET /api/workbench.environment.list?sessionId=...&path=...` 和 `GET /api/workbench.environment.read?sessionId=...&path=...`：在已绑定环境的工作区内列目录和读取 UTF-8 文件文本（最大 4 MiB）。路径限制在该工作区内；Host 世界的 Session 返回 409。
- `GET /api/workbench.git.status?sessionId=...`：分支、上游、领先/落后，以及带 `--numstat` 计数的已暂存/未暂存/未跟踪状态。
- `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`：结构化的统一 diff 块和原始 diff 输出。
- `POST /api/workbench.git.act`：暂存、取消暂存、全部暂存、全部取消暂存和丢弃操作。
- `GET /api/workbench.proxy?url=...`：为 Browser 标签回退提供的有大小限制的 HTTP(S) HTML 预览代理。

### Client Slots 和标签

- `sidebar.right.tab.guide` 链式替换（`StartGuide`），含 URL/文件搜索栏、六项启动器和实时 Session 分区（`Subagents`、`Side Questions`、`Background Tasks`）。
- `review` 标签（`ReviewTab`），含统一/分栏 diff 模式、暂存控件和内联的 Comment-to-Chat。
- `files` 标签（`WorkspaceFilesTab`），含工作区目录浏览、文件创建/编辑和 `⌘S` 保存。绑定到隔离环境的 Session 中，它列出并编辑环境的工作区（例如 `/workspace`），在工具栏显示提供者和路径，并隐藏新建文件夹与删除；环境查询返回前不列出任何内容，环境不可达时显示拒绝原因而不是 Host 文件。
- `terminal` 类型的 `sidebar.right.pane.tab.context` 提示行（`EnvironmentContext`），说明终端标签运行在已绑定环境中还是仍在 Host 上。
- `side-chat` 标签（`SideChatTab`），在同一工作区中承载并行 DSH Session，并可提升到主视图。
- `sidebar.right.tab.document.actions` 的 `Edit` 按钮，在 `files` 编辑器中打开已预览的工作区文件。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

Host 部分从 [`src/index.ts`](src/index.ts) 提供这些路由，路径限制在 [`src/cwd.ts`](src/cwd.ts)，环境路由在 [`src/environment.ts`](src/environment.ts)，文件操作在 [`src/files.ts`](src/files.ts)，Git 命令在 [`src/git.ts`](src/git.ts)，预览代理在 [`src/proxy.ts`](src/proxy.ts)。Client 部分从 [`src/client/index.ts`](src/client/index.ts) 注册 slots 和标签。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [包总览](../../README.zh.md)列出各包分组。

-----

<a id="model-experience"></a>
## 模型体验

间接通过 `ctx.conversation.send` 影响模型：`ReviewTab` 将按 `<path>` 或 `<path>:<line>` 加上评论正文格式化的内联评论作为普通用户消息提交到 Session，`SideChatTab` 承载一个并行 Session，其消息通过正常用户提交到达模型；本包不注册系统提示词或工具。

#### KV Cache 影响

无直接影响；提交的评审评论仅追加普通用户轮次，不会改写先前提示词 token，Side Question 则在独立的 Session 中运行。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **大小限制** — 文件写入和预览代理各自将内容限制为 4 MiB。
- **预览代理** — 代理只提供 HTML 预览，是拒绝被嵌入的页面的回退方案。
- **环境文件** — helper 协议没有新建文件夹和删除操作，因此环境内不提供这两项。没有存活 Agent 的 Session 只有在其日志和常驻者章程都没有指明隔离环境时才读取 Host 工作区；只有 Agent 的 realm 挂载了环境的 subprocess 提供者时，终端标签才运行在环境中，提示行会报告这一点。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
