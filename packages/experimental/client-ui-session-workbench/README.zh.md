---
description: "Session 右侧栏工作台：新标签页、会话摘要、Git Review、工作区文件编辑器和并行 Side Question 对话。"
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-client-ui-session-workbench`

[English](README.md) | 中文

## 概述

文件和审查页在操作失败时保留已加载的内容。关闭错误提示不改变数据和草稿。

双端（Host 与 Client）实验插件，在现有 `Terminal` 和 `Browser` 标签旁提供 Session 右侧栏工作台（新标签页、`Review`、`Files` 和 `Side chat`）。侧边提问输入框通过输入栏的权限控件（`conversation.side.permission`）显示其自身 Session 的访问模式：模式图标，面板足够宽时附带名称，菜单与主输入栏相同。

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
- `GET /api/workbench.environment.list?sessionId=...&path=...` 和 `GET /api/workbench.environment.read?sessionId=...&path=...`：在已绑定环境的工作区内列目录和读取 UTF-8 文件文本（最大 4 MiB；更大的文件返回 413，错误码 `file-too-large`）。路径限制在该工作区内；Host 世界的 Session 返回 409。
- `GET /api/workbench.git.status?sessionId=...`：分支、上游、领先/落后，以及带 `--numstat` 计数的已暂存/未暂存/未跟踪状态。只报告会话工作区目录内的文件，路径相对该目录；仓库从更上层目录开始时也是如此。下面的操作范围相同。
- `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`：结构化的统一 diff 块和原始 diff 输出。
- `POST /api/workbench.git.act`：暂存、取消暂存、全部暂存、全部取消暂存和丢弃操作。没有记录目录的 Session 返回 404；上面的读取路由会改用沙箱根目录。
- `GET /api/workbench.snapshot.match?sessionId=...&snapshot=...`：恢复某个快照是否不会改动任何工作区文件。
- `GET` 与 `POST /api/workbench.worktree`：会话的 worktree 和可打开的分支；`open`、`leave`、`remove` 改变它。只有连接所有者可以访问，回合运行中和隔离环境会拒绝；之后会话的文件、Git 和快照路由都使用该 worktree。带 `create` 和 `carryFrom: <sessionId>` 的 `open` 让新分支从该会话的 HEAD 开始，并把它当前被跟踪或未被忽略的文件作为未提交的改动复制进 worktree，源文件夹、索引和 stash 列表保持不变；复制失败时移除该 worktree 和分支。源文件夹是稀疏检出（sparse checkout）时会被拒绝。

### Host 服务 `ctx.sessionSnapshots`

`capture(sessionId)` 保存 Session 工作区中由 Git 跟踪或未被 Git 忽略的文件；`restore(sessionId, id)` 使工作区与已保存的状态一致，并返回被替换状态的 id。`matches(sessionId, id)` 把工作区与已保存的状态比较，不保存任何内容。`sharing(sessionId)` 列出当前挂载在同一工作区目录上的其他存活 Session，便于调用方在恢复前拒绝或通知它们。各方法都返回有类型的结果。快照是 `refs/orsus/checkpoints/` 下的一个提交；索引、HEAD、分支、stash 和配置保持原样，不运行任何钩子。

`capture` 接受中止信号以及文件数和字节数限制，`release(sessionId, id)` 删除一个已保存状态；恢复到仓库的另一个检出目录会以 `workspace-changed` 拒绝。

恢复只写入和删除有差异的内容，只在工作区内操作，从不经由指向工作区外的符号链接，也不改动被忽略的文件和嵌套仓库。当写入会毁掉任何快照都没有保存的文件时，返回 `would-overwrite` 且不做任何改动。以下情况会被拒绝：目录不在 Git 工作树中、目录被仓库忽略、Session 没有记录目录、Session 的文件位于隔离环境。恢复中途失败时会把原有文件放回；若放不回，则返回 `restore-incomplete` 和这些文件的快照 id。

### Client Slots 和标签

- `sidebar.right.tab.guide` 链式替换（`StartGuide`）：搜索文件与网址的输入框、通过 Host 文件搜索列出的匹配工作区文件、“文件”“浏览器”“侧边对话”“终端”四个工具，以及建议项：正在运行的后台任务最后打印出的本机回环地址、Git 工作区中最多两个改动过的文件、“建议”标题行上带改动数的“审查变更”链接。输入文字会筛选改动过的文件；回车依次选择：在浏览器标签页打开网址、打开第一个匹配的文件、打开匹配的网站，否则以该文字筛选并打开“文件”标签页。
- 会话头部的会话摘要按钮在协作智能体运行期间显示安静标记，打开包含计划、变更、协作智能体、后台任务、最近输出与来源的摘要面板；轮次的改动链接在变更页显示该轮记录的改动；读取 Git 状态失败时会显示出来，编辑控件需要发送提示的权限。
- `review` 标签（`ReviewTab`），含统一/分栏 diff 模式、暂存控件和内联的 Comment-to-Chat。放弃变更前会先确认，并指明会丢失什么：已跟踪文件丢失未暂存的行，未跟踪文件整个删除。
- `conversation.composer.project`（`ProjectSeat`）：输入框底栏的项目名称变为打开 `files` 工具的按钮。另行命名过的工作区显示其名称，而非文件夹名。
- `files` 标签（`WorkspaceFilesTab`），含工作区目录浏览、文件创建/编辑和 `⌘S` 保存。删除文件前会先确认。重命名到已有名称会被拒绝。上传可一次选多个文件；对名称已被占用的文件，只询问一次：替换、以带编号的名称两个都保留，或取消这些文件。编辑器持有整文件读取得到的原样文本（末尾换行、CRLF 行尾，Host 文件还包括字节顺序标记）；编辑时插入的行尾采用文件中最常见的一种。超过 Host 的 `maxFileBytes` 的文件不可编辑：只读显示第一页，读不出任何一页时只显示提示。保存 Host 文件时附带读取到的版本，文件在此之后已改动则拒绝保存；环境文件没有版本。打开的文件在标签页打开期间保留，其他标签页或新的会话视图替换其内容后也一样；刷新页面后不再保留。未保存的编辑按会话、文件系统与路径保留，直到保存或放弃，关闭文件、标签页或页面都不会丢失；最多存储 `drafts.maxFiles` 个文件（默认 20）和 `drafts.maxBytes` 字节（默认 4 MiB），两者都在本包 cordis.yml 条目的 `config` 下设置。超限的草稿只留在内存中，标签页列出需要放弃其草稿的最早几个文件；只有成员选择放弃时才会删除。只在内存中的草稿（超限、存储拒绝或含 NUL 字符）会使离开页面前先询问。删除会话保留其草稿，因为删除的会话可以从归档恢复。若开始编辑后文件已被改动，会给出提示。文件树位于右侧；宽度低于 570px 时，标签页只显示文件树或打开的文件其中之一。“新建文件”“新建文件夹”“上传文件”“刷新”位于文件树的上下文菜单（右键、菜单键或 Shift+F10；触屏上为搜索框旁的按钮）；从某一行打开时，它们作用于该行所在的文件夹。文件树隐藏 `.git`，默认展开第一个含改动的文件夹，并按 Git 状态把改动文件标为 `M`、`A` 或 `U`（仅 Host 文件）。编辑器显示行号并对长行换行。绑定到隔离环境的 Session 中，它列出并编辑环境的工作区（例如 `/workspace`），在文件树上方显示提供者和路径，并隐藏新建文件夹与删除；环境查询返回前不列出任何内容，环境不可达时显示拒绝原因而不是 Host 文件。已删除 Session 的未保存编辑会被丢弃；归档则保留。
- `terminal` 类型的 `sidebar.right.pane.tab.context` 提示行（`EnvironmentContext`），说明终端标签运行在已绑定环境中还是仍在 Host 上。
- `side-chat` 标签（`SideChatTab`），在同一工作区中承载并行 Orsus Session（尚未使用时不显示新会话页面）。主 Session 属于某个智能体时，侧边对话以该智能体的身份回答，受其限制约束，并使用主 Session 的模型；Host 拒绝其中任一项时，新 Session 会被删除，标签页提供重试。上次选中的侧聊已关闭且没有其他侧聊正在打开时，从工具面板重新打开会继续当前父会话上次选中的侧聊。若其他标签仍在使用该对话，新标签另开独立对话。无法确认所属标签的旧记录仍可从历史中手动选择。用“侧边对话历史”按编号和标题切换，或点“新建侧边对话”（+）另开独立对话。重启后恢复的标签页保留各自的选择。本地索引只保存页面和会话 ID。聊天记录由子会话保存，也列在常规历史中。无法访问时可重试，不替换历史记录。单行输入框用来提问，也可以停止正在生成的回答；模型、访问权限和附件在“在主视图打开”之后可用。“带回主对话”按钮把最近一个问题放入主对话输入框而不发送。
- `artifacts` 标签页（`ArtifactsTab`）列出会话交付或改动过的文件，展开后显示其当前文本。
- `sidebar.right.tab.document.actions` 的 `Edit` 按钮，在 `files` 编辑器中打开已预览的工作区文件。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

Host 部分从 [`src/index.ts`](src/index.ts) 提供这些路由，路径限制在 [`src/cwd.ts`](src/cwd.ts)，环境路由在 [`src/environment.ts`](src/environment.ts)，文件操作在 [`src/files.ts`](src/files.ts)，Git 命令在 [`src/git.ts`](src/git.ts)，快照在 [`src/snapshots.ts`](src/snapshots.ts)。Client 部分从 [`src/client/index.ts`](src/client/index.ts) 注册 slots 和标签。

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

- **大小限制** — 文件写入将内容限制为 4 MiB。
- **快照内容** — 不保存被忽略的文件、嵌套仓库、空目录以及可执行位以外的权限。转换或过滤文件的 Git 属性在捕获和恢复时生效。
- **快照保留** — `refs/orsus/checkpoints/` 下的引用保留到其所有者调用 `release` 为止。
- **其他写入方** — 恢复不会停止写入同一目录的后台进程或其他 Session；调用方可通过 `sharing(sessionId)` 拒绝或通知共享该目录的存活 Session。
- **环境文件** — helper 协议没有新建文件夹和删除操作，因此环境内不提供这两项。没有存活 Agent 的 Session 只有在其日志和常驻者章程都没有指明隔离环境时才读取 Host 工作区；只有 Agent 的 realm 挂载了环境的 subprocess 提供者时，终端标签才运行在环境中，提示行会报告这一点。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
