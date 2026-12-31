---
description: "Web 客户端的文件页：编辑器分组、标签页、文件夹视图、快速打开、搜索、草稿、废纸篓，以及基于工作区文件实体的侧边栏文件树。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-files

[English](README.md) | 中文

## 概述

本包为空间目录渲染文件页和侧边栏的“文件”区。文件、打开的标签页和标签页关闭通知都是工作区领域的实体，由 [`workspace-knowledge`](../workspace-knowledge/README.zh.md) 提供；工作区内的编辑使用工作区动作，因此成员和智能体在相同的审批下编辑同一批文件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

“关联本地文件夹”保留原路径。单击列表、网格或关联目录树里的文件可在 Orsus 内打开，复选框用于多选。只有主动选择系统应用才会外部打开。写入会改变原件。支持文件句柄的客户端还可单独关联一个文件，权限仅及该文件。保存 UTF-8 文本时会申请写权限并检查外部改动。发现冲突时保留草稿。取消关联不删除原件。

侧边栏和文件页在同一帧跟随当前会话的工作文件夹（`uiWorkspace.currentFolder`），顶部以单行 `<folder> · <device>` 标题配合悬停完整路径展示当前位置，切换或连接中立即显示内存保留目录行（附带安静的“正在刷新”或“离线，上次读取于 <time>”状态）或骨架屏，优先列出当前设备文件夹并将其余设备折叠为按设备分组的独立条目。关联文件夹或选择**设为工作文件夹**会调用 `uiWorkspace.selectLocation`（会话已开始时在目标目录开启新会话并明确提示），不会改写空间主挂载，也不会用本机文件系统对远端设备执行同步。右击根目录或按 Shift+F10 可在此新建会话；关联单文件、新建、导入副本和最近删除都在文件操作菜单中。

单击文件可在临时标签页中预览，双击或编辑可固定标签。主目录、关联文件夹和单个文件共用编辑区。分栏打开同一关联文件时共用一份草稿。关闭最后一个标签时，可以保存或放弃修改。关联原件及其草稿只保留在本机，退出前请先保存。

“文件操作 → 导入副本”保留所选文件夹及内部层级。只读目录选择器会保留空文件夹，也支持直接选择空文件夹。读取中断时，本次选择的内容不会加入队列。旧版选择器只返回文件，界面会提示空文件夹将被跳过。副本的改动不会写回原件。默认保留重名文件，仅文本冲突可选择替换。二进制上传需要所有者或管理员权限。全部确认后自动关窗，重试会跳过已确认项。取消会停止后续导入，当前项可能已经写入，请刷新核对。

在挂载了 `workspace-domain` 和 `workspace-knowledge` 的 Host 上，把本包与 [`client-workspace-store`](../client-workspace-store/README.zh.md) 一起启用为 Web 客户端插件。客户端入口等待 `workspaceStore` 服务和 `workspace` Remote，然后注册 `space-files` 主面板、侧边栏导航中的“文件”区，以及 shell 叠层中的提示堆栈。本包没有配置字段，Host 入口为空操作。 其他浏览器插件可使用共用的 `FILES_PANEL_ID` 导出定位该面板。

| 界面 | 行为 |
|---|---|
| 侧边栏文件树 | 先文件夹，再按名称排列的文件。单击打开预览标签页，双击或回车固定它，F2 重命名，Delete 先询问再移入废纸篓，行可以拖到文件夹上移动。新建文件和新建文件夹在文件树的一行里命名。行的右键菜单还有新建文件、新建文件夹、复制、移动到、复制路径和文件夹视图；空白处的菜单提供新建文件、新建文件夹、选择文件夹、刷新和全部折叠。 |
| 编辑器分组 | 最多三组，每组有自己的标签栏和状态栏，根目录以下的内容还有面包屑。文件夹视图列出根目录或某个文件夹，支持筛选、排序、列表或网格、上传、新建行，以及打包为单个 ZIP 批量下载和移到回收站；`#/files/folder` 在根目录打开它。Markdown 和 HTML 文件可在一侧打开实时预览。窄于 1024 px 时分组合并为一组。在文件夹视图中新建的文件留在该视图，焦点落在其行上；放弃命名后焦点回到“新建”。 |
| 草稿 | 编辑内容保存前留在浏览器中。其他写入者在此期间改动了文件时，编辑器显示磁盘版本，并提供对比、保留我的和重新加载。保存被拒绝时草稿保留。 |
| 标签页 | 成员打开的标签页是 `tab` 实体，因此第二台设备显示同样的标签页。其他地方的删除或重命名通过文件列表传到标签栏，关闭的标签页会留下带“还原”操作的通知。 |
| 智能体写入中 | 智能体的某一轮正在写入文件时，编辑器显示该智能体的名字；仅当 Host 允许该成员停止那个 Session 时提供“停止”。 |
| 废纸篓 | 删除的文件夹或文件连同子树进入 Host 废纸篓，可以还原或彻底删除。因绑定而被拒绝的删除会列出绑定并提供“停止并删除”。删除成员标签页中打开的内容，或删除含有被页面引用的文件时，按钮一开始就是“停止并删除”，并列出这些页面。移动到重名位置时可选“两个都保留”或“替换”，两者都能一步撤销。 |

所有行都以 CRLF 结尾的文件，保存时仍写入 CRLF。每个文件同时只进行一次保存：其间再次请求的保存会在之后写入新输入的内容；进行中的保存被拒绝时则不再尝试。拒绝、转交收件箱和 Host 不可用都会显示一条提示。原因文本来自词典中的 `file.*` 和 `undo.*` 键。没有空间成员身份时，页面说明该空间尚未打开并提供重试，侧边栏分区只保留标题；已登录的访客只能阅读文件，不能修改。连接丢失时，本机所有者已载入的页面和草稿仍留在屏幕上。主机报告重名时，名称输入框保持打开并显示错误。 窄窗口中，从侧栏目录树打开文件或文件夹会收起抽屉。 保存和撤销不会覆盖应用之外的修改：操作会被拒绝并重新读取文件。开始另一项文件操作时，之前的撤销通知会立即移除；从侧边栏文件树打开对话框时，窄窗口抽屉会关闭。

查看者会看到只读提示栏。打开某个文件时可以为该文件**申请编辑权限**；等待中的申请不能重复发送，批准后即可编辑并保存该文件。新建、重命名、移动和删除仍不可用。

无法读取的目录会说明原因（被拒绝访问、被其他程序占用、已不存在、路径过长）并提供“重试”按钮，上一次的列表保留在屏幕上。同步若有条目未能读取，会列出其中最多三项及原因，原有记录保持不变。依赖与构建目录标记为“按需”：打开时只读取当前这一层。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`mount.tsx` 注册词典、面板、面包屑、侧边栏区和提示堆栈，并绑定组件读取的运行时。侧边栏区和页面在挂载时各自向 store 请求 `file` 种类。文件文本通过 `workspace.get` 读取，并按修订缓存。展开的文件夹和工作台布局记在浏览器中。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.tsx`](src/client/mount.tsx) | 注册与运行时绑定 |
| [`src/client/runtime.tsx`](src/client/runtime.tsx) | 绑定的服务、翻译器和提示 |
| [`src/client/store.ts`](src/client/store.ts) | 文件动作、草稿和工作台 reducer |
| [`src/client/data.ts`](src/client/data.ts) | 文件列表上的纯函数 |
| [`src/client/kinds.ts`](src/client/kinds.ts) | `file`、`tab`、`notice` 的实体类型 |
| [`src/client/Files.tsx`](src/client/Files.tsx)、[`Group.tsx`](src/client/Group.tsx)、[`Editor.tsx`](src/client/Editor.tsx)、[`FolderView.tsx`](src/client/FolderView.tsx) | 工作台 |
| [`src/client/Explorer.tsx`](src/client/Explorer.tsx)、[`FilesSidebar.tsx`](src/client/FilesSidebar.tsx) | 侧边栏文件树 |
| [`src/client/working-folder.tsx`](src/client/working-folder.tsx) | 会话工作文件夹同步、保留目录列表与按设备分组辅助实现 |
| [`src/client/Extra.tsx`](src/client/Extra.tsx)、[`dialogs.tsx`](src/client/dialogs.tsx) | 搜索、上传、审阅、废纸篓和对话框 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工作区知识](../workspace-knowledge/README.zh.md) — `file`、`tab`、`notice` 种类及其动作。
- [工作区 store](../client-workspace-store/README.zh.md) — 实体缓存和 `act`。
- [实验性包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，本浏览器插件不注册面向模型的输入。智能体通过 Host 的工作区动作修改同一批文件。

#### KV 缓存影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **文件限制** — 文本编辑上限为 1.5 MB。能读取相应数据时，图片、PDF、Office 文档和音视频提供只读预览。
- **页面刷新** — 未保存的草稿保存在内存中，刷新后丢失。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
