---
description: "在“文档”主面板中打开、编辑、评论、分享、移动和回收工作区的文档。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-docs

[English](README.md) | 中文

## 概述

这个浏览器插件在工作区存储的 `doc` 与 `comment` 类型之上提供“文档”主面板。成员可以打开页面，在块编辑器中编辑标题、图标和正文，把评论锚定到选中的文字，分享给人和智能体，移动页面，并在回收站中恢复或永久删除。Host 入口不增加任何行为。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在带有 slots、locale、layout、breadcrumbs、工作区存储和空间成员的 Web 组合中挂载 `/client` 入口。它注册 `docs` 主面板、顶栏操作、面包屑和 `uiSpaceDocsOpener`。该服务存在时，从空间树打开页面会在此面板显示文档；其他页面仍留在空间面板。空间面板提供 `uiSpaceShowPage` 时，空间树会高亮当前打开的文档。

### 页面与保存

正文以 Markdown 存储，以块的形式编辑。输入停顿 700 毫秒后写入一次，并带上页面上次读取的修订。Host 拒绝该修订时，页面显示冲突条，点击“重新载入”读取 Host 的文本。变更流中断时，页面显示离线条。顶栏在静止时显示“已保存”，其后依次是评论按钮、分享和页面菜单，位于“询问”入口之前。面包屑路径以“空间”开头，后接页面的各级上级。

包含 `[文字](dsh-file:<id>)`、`[名称](mention:<principal id>)`、`[标题](page:<id>)` 或 `[文字](https://…)` 链接的段落以只读方式显示，分别呈现为文件标签、提及标签、文档链接和外部链接。`> [!note] 文字` 是提示块，连续的 `|` 行是只读表格；两者都会原样写回。

### 评论

在编辑器中选中文字会设置下一条评论的锚点。评论的锚点在编辑后保持，文字被删除的评论显示为已脱离。线程支持回复、解决与重新打开、删除。

### 分享、移动与回收

分享列出有权访问的人和智能体，并设置查看或编辑。移动时不能选择页面本身或其子页面。删除前会列出子页面和链接到它的页面。回收站可以恢复页面，也可以在确认后永久删除一个或全部页面。

封面、状态、项目、负责人、空白页和数据库之外的模板、历史、导入导出、公开链接、通用访问、继承、数据库视图仍然显示，并以禁用状态说明原因。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

`DocsController` 保存打开的页面、已加载的正文、保存状态和对话框，并通过 `WorkspaceStore.act` 运行每个动作。列表不含文档正文，所以控制器用不缓存的 `WorkspaceStore.read` 读取。`selfRev` 记录页面自己的写入产生的修订，避免页面再次读取自己的改动。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 注册面板、顶栏、面包屑和打开器 |
| [`src/client/controller.ts`](src/client/controller.ts) | 状态、保存和动作 |
| [`src/client/Docs.tsx`](src/client/Docs.tsx) | 面板状态、提示条和对话框 |
| [`src/client/DocPage.tsx`](src/client/DocPage.tsx) | 图标、标题、属性、编辑器、反向链接 |
| [`src/client/Comments.tsx`](src/client/Comments.tsx) | 评论栏 |
| [`src/client/Dialogs.tsx`](src/client/Dialogs.tsx) | 分享、新建、移动、删除和回收对话框 |
| [`src/client/markdown.ts`](src/client/markdown.ts) | Markdown 与编辑器块 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工作区存储](../client-workspace-store/README.zh.md)负责实体缓存和动作。
- [实验包](../README.zh.md)说明孵化状态。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这个浏览器插件不注册面向模型的输入。

#### KV 缓存影响

无；本包仅渲染浏览器界面，不改变模型提示词或工具声明。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 数据库显示空状态，因为 Host 还没有数据库行或视图。
- 封面和负责人编辑等待 Host 支持。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
