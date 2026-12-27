---
description: "用 git 工作树快照和文件工具编辑前后的整文件捕获汇总每个顶层轮次改动的文件，以 workspace/changes Session 事件宣告，并在 Session 存活期间提供摘要和逐文件对比；配置、仓库要求与覆盖规则。"
kind: "package-reference"
---

# @moonweaveai/orsus-workspace-changes

[English](README.md) | 中文

## 概述

本插件汇总每个顶层轮次改动了哪些文件、每个文件的行数，并提供每个所列文件在轮次开始与结束时的内容对比。它比较 git 工作树快照，并在文件工具首次编辑前和轮次结束时复制其编辑的每个文件。没有仓库或没有 git 时，只列文件工具的编辑。Session 日志收到一条写明轮号的 `workspace/changes` 事件，有快照的轮次还收到一条可供还原的 `workspace/restore-point` 事件；摘要、对比和快照留在 Host 上，直到 Session 释放。Web 卡片渲染它们。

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

正式提供的 Web bundle 挂载本插件。任何具备 `subprocess` 能力且 Host 上有 git 可执行文件的组合都可以挂载它：

```yaml
- name: '@moonweaveai/orsus-workspace-changes'
  config:
    maxFiles: 500
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `30000` | 单条 git 命令允许运行的毫秒数，超时则放弃本轮记录 |
| `outputMaxBytes` | `8388608` | 每条命令保留的 git 输出字节数，diff 列表更大时放弃本轮记录 |
| `maxFiles` | `500` | 单份摘要携带的最大文件数；`total` 仍报告完整数量 |
| `maxFileBytes` | `2097152` | 文件在文件工具编辑前后被捕获、或从快照读出做对比所允许的最大字节数；更大的文件不提供对比，其中在文件工具编辑前后被捕获的也不带行数 |
| `diffTimeoutMs` | `100` | 逐行对比允许运行的毫秒数，超时后退化为整文件替换 |
| `maxConcurrentCommands` | `4` | 所有 Session 合计同时运行的 git 程序数；超出的等待 |

本插件需要 `subprocess` 与 `fs` 服务。有工作目录且不是子代理来源的 Session 都会被记录；子代理 Session 不记录。运行中的 Session 在第一轮开始时做一次快照。之后的轮次只在第一次没有被证明为只读或搜索的工具调用之前，或在文件工具编辑之前做快照，因此只读的轮次不运行任何 git 程序，也不宣告还原点；这种轮次中不经任何工具调用产生的改动不会列出。快照通过私有 index 写入 Session 自己拥有的临时对象目录，仓库自己的对象库以只读 alternate 的方式挂接；仓库的 index、对象、工作树和 ref 保持不变，用户此前未提交的改动也不会进入摘要。Session 释放时删除该目录。工作目录内的嵌套仓库和 submodule 记录为 gitlink，其内部改动不会出现。不在任何 git 仓库内的工作目录不做快照。没有 git 时——或者 macOS 上只有 `/usr/bin/git` 的开发者工具桩程序时——同样定位不到仓库，插件记录一次日志。两种情况下摘要都只列下文所述的文件工具编辑，并以工作目录作为工作区；shell 的改动不会出现。

在 `write`、`edit` 或有修改作用的 `str_replace_editor` 调用解析目标并取得修改防护之后，记录器在实际修改前把该文件复制到 Session 的临时目录，每轮每个路径只复制第一次，轮次结束时再复制一次；副本按其字节的 SHA-1 命名，相同内容只存一份。这一步不需要 git。仓库定位与显示路径保留原始项目；即使 Session 切换目录，文件捕获仍跟随该操作已解析的目标。快照覆盖到的路径保留 git 的行数；其余路径由副本提供，也就是匹配忽略模式的文件、仓库之外的文件，以及没有快照时的每一次文件工具编辑，行数来自两份副本的逐行对比，因此同一文件的重复编辑只计一次，文件工具编辑之后的 shell 改动也包含在内。轮次结束时内容没有变化的路径不会列出。超过 `maxFileBytes` 的副本不会保存：该文件列出时带 `oversized`，没有行数；两侧都这么大的路径同样列出，因为没读过的内容永远不能认定为没有改动。只差一个末尾换行的路径对比为两侧相同，而 git 仍会把那一行计入行数。`/tmp` 与平台临时目录下的文件被排除，除非它们位于仓库内。快照覆盖范围之外只通过 shell 命令做出的改动不会被记录。

每个文件携带持久的 `path`——位于工作目录内时为相对路径，否则为绝对路径——以及用于排序和标签的 `display` 路径：相对路径，仓库内位于工作目录之上的文件为 `../` 路径，家目录下的文件为 `~` 路径，其余为绝对路径。文件按 `display` 的码元顺序排序，因此上级路径和绝对路径排在工作目录自身文件之前。`workspace/changes` 事件只携带轮号；`ctx.workspaceChanges.summary(sessionId, seq)` 返回该序号的事件宣告的摘要，Session 已释放或本 Host 进程从未记录时返回 undefined。`ctx.workspaceChanges.diff(sessionId, seq, index, signal)` 对比该下标所列的文件：从两棵快照树或两份副本得出带三行上下文的 hunk；git 报告为二进制或某一侧含 NUL 字节时返回 `binary`；某一侧超过 `maxFileBytes` 时返回 `oversized`。逐行对比运行超过 `diffTimeoutMs` 时退化为一个替换全部行的 hunk，并标记 `coarse`。因此 Host 重启后重新打开的对话，先前轮次既没有卡片也没有对比。

每个有 git 快照的顶层轮次在停止时还会宣告一个还原点：记录器追加一条可忽略的 `workspace/restore-point` 事件，其自身序号指代该轮第一次改动之前的状态，`cutSeq` 是该轮之前的最后一条事件，因此在 `cutSeq` 处切开的 `fork` 会从同一点分出对话。`ctx.workspaceChanges.restorePoints(sessionId)` 列出本 Host 仍持有的还原点，没有快照的 Session 不宣告任何还原点。该事件从不进入模型。

`ctx.workspaceChanges.restore(sessionId, point, authority, signal)` 把工作区还原到某个还原点，即“全部撤销”。快照显示自那时起改动过的每个文件都被改写为先前内容或被删除，快照覆盖之外、文件工具编辑过的文件则从编辑前的捕获副本复制回来。当前状态先被保存为一个 `before-restore` 还原点，因此还原那个点就能撤销这次还原，`workspace/restored` 事件记录该点、保存的点、文件数量与批准。轮次运行时拒绝还原（`busy`），Host 不持有的点拒绝（`unknown-point`），授权不成立时拒绝（`unapproved`）：`{ kind: 'owner' }` 是所有者亲自确认的调用，`{ kind: 'approval', id }` 要求该 Session 日志里有针对工具 `workspace/restore`、原因为 `restoreApprovalReason(point)` 的 `approval/asked`，以及 `allowed-once` 的决定；一次批准只授权一次还原。工具效果从不重放，用户在该点与还原之间做的编辑也会被还原。还原后，存活的 Agent 会在日志中收到一条 `workspace-restored` 通知；它随下一次请求到达模型，不会启动轮次。 如果保存 `before-restore` 点的那次还原之后文件又被编辑，还原该点会被拒绝（`changed`）。如果文件写完后无法记录这次还原留下的状态，仍会追加 `workspace/restored` 事件并记录一条警告，此时还原它的 `before-restore` 点会覆盖之后的编辑。

工具结果的 `meta.testRun` 带有非负整数 `passed` 与 `failed`，并可选带 `skipped` 与字符串 `command` 时，就发布了一次测试运行。该轮摘要把最后一次运行连同结果的事件序号放进 `tests`，评审因此可以显示“18 个测试通过”并打开该次运行的输出；格式不对的 `meta.testRun` 被忽略。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

每个 Session 一个 `TurnRecorder`，串行化其 git 工作。第一次 `turn/start`，以及之后轮次中第一个可能改动文件的调用或编辑，排入基线：`rev-parse` 每个 Session 只定位一次仓库并创建 Session 的临时对象目录，然后在临时 index 上执行 `add --all --ignore-errors` 与 `write-tree` 得到 tree id。临时 index 以上一次快照留下的 index 为起点，因此 git 只读取此后改变的文件；首次快照、仓库 index 改变之后，以及两者包含的被忽略路径不同时，则以仓库的 index 为起点；不可读的文件被跳过并以 git 的退出码 1 报告，快照接受这个退出码。每轮持有自己的状态对象，因此被中断的轮次仍在运行的记录会在下一轮开始后保留自己那一轮的文件。每条命令都带 `GIT_OBJECT_DIRECTORY` 指向临时目录、`GIT_ALTERNATE_OBJECT_DIRECTORIES` 指向仓库的 objects，因此已提交内容从仓库读取，新对象不会落进仓库。每次 `tools/pre-execute` 在调用的效果类别既不是 `read` 也不是 `search` 时排入基线，然后在工具运行前等待该队列，因此没有修改能先于其基线发生；文件系统的 `fs/write-intent` 与 `fs/edit-intent` waterfall 委托防护决策，然后排入并等待对已解析目标的捕获，确保副本先于修改，`tool/result` 事件只标记本轮有结果需要记录。`agent/turn-stopping` 在轮内记录：第二次快照、两棵树之间的 `diff-tree -r -M --numstat`、对工作树内已捕获路径的 `check-ignore`、对每个未覆盖路径的第二次复制与逐行对比、追加事件，以及按事件序号保存摘要和每个所列文件两侧的内容来源，即快照树中的路径或一份副本。对比在被请求时计算：`ls-tree -l` 定位快照一侧并取其大小，`cat-file blob` 在 `maxFileBytes` 之内读出，副本从磁盘读取，两侧随后走同一个带超时的逐行对比。`turn/end` 仅在最后一次记录尝试之后仍有工具结果结束时再次记录，这覆盖了中止、失败和被转向的轮次，且不会重复一次失败的尝试；早先记录之后的空列表会取代它。仓库的 index 只读取。

git 通过 `subprocess` 能力运行，使用净化后的环境、`GIT_CONFIG_COUNT=0`（凭据清理会移除索引配置的键，因此不继承这些环境配置）、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、配置的超时与有界输出。任何步骤失败都会放弃本轮记录并给出警告；下一轮重新开始。Session 释放与插件释放会中止排队的工作、忘记摘要并删除临时目录。

还原点由 `agent/turn-stopping` 宣告，该事件没有运行时则在 `turn/end` 之后宣告，因此每个还原点落在轮内固定的位置，而不是基线快照恰好完成的位置。还原在记录器的队列上运行：把当前工作树快照为 `before-restore` 还原点，用 `diff-tree --no-renames` 列出与目标 tree 不同的每个路径，删除目标中没有的路径，其余路径在与快照相同的过滤器和钩子禁用条件下，通过读自目标 tree 的临时 index 用 `checkout-index -f` 写回。git 覆盖不到的路径，从目标轮及其后每一轮中该路径最早的捕获副本重放。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web 产出物](../../client/ui-deliverables/README.zh.md)——读取所提供摘要并打开其文件的改动文件卡片。
- [子进程能力](../../subprocess/README.zh.md)——git 运行所经过的接缝。
- [历史本轮改动文件卡片决策](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md)——快照设计、覆盖规则、暂缓的影子仓库与被否决的备选方案。

<a id="model-experience"></a>
## 模型体验

### 工作区还原通知

#### 模型看到的内容

当 `ctx.workspaceChanges.restore(...)` 对存活的 Agent 执行成功时，记录器注入一条 `workspace-restored` 通知消息（`source: { kind: 'workspace-restored', form: 'notice', summary }`），告知 Agent 已还原到哪个还原点，并提醒其在依赖或编辑文件前重新读取。记录器不注册工具或提示词段落，`workspace/changes` 事件也只由客户端读取。

#### Token 影响

正常轮次不增加任何 Token。每次完成还原会追加一条简短的通知用户消息（约 30 个 Token），随后续模型请求送出且不触发新轮次。

#### KV Cache 影响

还原通知追加在对话历史末尾，已缓存的提示词前缀保持有效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 摘要、快照树与捕获的副本只在本 Host 进程内随其 Session 存活；Host 重启后重新打开的对话，先前轮次既没有卡片也没有对比。这是既定行为：Host 已经打不开内容的卡片不显示。
- 快照期间 `core.splitIndex` 仍会向仓库自己的 git 目录写入 `sharedindex.*` 文件。
- 快照的 git 命令不运行仓库配置指定的任何钩子、文件系统监视器、过滤器、外部差异程序、文本转换或传输，包括记录为 gitlink 的嵌套仓库中的配置。发生改动的过滤文件（例如 git-lfs 文件）按工作树字节比较。过滤器或索引条目列表超过输出上限时放弃本轮，超大仓库可能受影响。这不涵盖用户、IDE 或代理 Shell 运行的 git，也不涵盖在列出配置与快照之间发生的配置改动。
- 快照与恢复遵循仓库适用的 `core.autocrlf`、`core.eol` 和 `text` 设置。`core.autocrlf=true`（Git for Windows 的默认值）时，恢复的文本文件与 `git checkout` 之后一样使用 CRLF 换行，即使原来是 LF。
- 需要 git 2.13 或更高版本以支持 `rev-parse --absolute-git-dir`；不支持的仓库格式或其他 git 失败会带着警告放弃本轮，而不是被当成普通目录。
- Session 的首次快照会把工作树里所有未跟踪且未被忽略的文件写进 Session 的临时目录；没有 `.gitignore` 却带着大体积构建产物的仓库，在 Session 释放前会占用同等的临时空间。
- 用户在轮次进行中自己做的编辑会被算到该轮。
- 不在任何 git 仓库内的工作目录只列文件工具的编辑，卡片里因此没有 shell 改动；Harness home 下的影子仓库暂缓，直到其排除规则能可靠地代替缺失的 `.gitignore`。
- 快照覆盖范围之外只捕获文件工具点名的路径：那里只被 shell 命令改动的文件不会出现，在首次文件工具调用之前被两者都改过的文件从该调用起开始对比。
- 每次文件工具编辑都会把整个文件复制一次，每轮每个路径一次，上限 `maxFileBytes`，即使快照也覆盖该路径；副本随 Session 的临时目录一起删除。
- 对比会把所列文件的完整文本送到客户端，包括被忽略的文件、工作目录之上的仓库文件和工作区外的文件；摘要路由只送路径和行数。必须把这类内容留在 Host 上的部署应把本插件组合出去。
- 退化为整文件替换的对比携带两侧的全部行，最多两倍 `maxFileBytes`。
- 还原点只在本 Host 进程内随其 Session 存活；重启后日志仍列出这些宣告，但它们不可还原，只剩按其 `cutSeq` 的 fork 可用。
- 还原只还原快照与文件工具捕获能看到的内容。快照覆盖之外只被 shell 命令改动的文件保持原样，超过 `maxFileBytes` 的已捕获文件保持原样并计入 `unrestorable`，变空的目录不会被删除。
- 还原需要 git 快照；工作目录不在仓库内的 Session，或没有 git 的 Host，不宣告还原点。测试运行读自 `meta.testRun`，目前没有内置工具发布它。
- Windows 路径在 `path` 中保留原生分隔符；`display` 始终用斜杠分隔。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
