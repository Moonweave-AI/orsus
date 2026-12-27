---
description: "工作区领域的工作模块：项目、任务、里程碑、已保存视图和日历时段，以及设计实验室的各项动作。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-work

[English](README.md) | 中文

## 概述

工作模块向工作区领域注册 `project`、`task`、`milestone`、`view` 和 `block` 实体类型及其动作。项目和日历页面通过 `workspace` Remote 读取这些类型，成员和智能体以各自的身份运行同样的动作。每个动作沿用设计实验室的名称和输入，写入一条活动行，并保存撤销它的逆动作。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

任务或项目的每次运行均单独记录。只有空间、发起人、智能体、项目、任务和工作目录均相同时，自动启动才会延续主机此前创建的会话。手动指定的会话不会成为后续运行的默认会话。

在 `ctx.workspaceDomain` 和 `ctx.storageDomain` 之后挂载本包。组织 profile 会挂载它。

```yaml
- name: '@moonweaveai/orsus-experimental-workspace-work'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `plannedRunCheckSeconds` | `20` | 两次查找到时的智能体计划运行之间的秒数。 |
| `plannedRunLateMinutes` | `30` | 超过计划时间后仍会启动的分钟数，例如电脑刚从睡眠中唤醒时。 |

### 类型与动作

| 类型 | 动作 | 权限 |
|---|---|---|
| `project` | `createProject`、`renameProject`、`updateProject`、`archiveProject`、`deleteProject`、`restoreProject`、`purgeProject` | 常规；`purgeProject` 敏感 |
| `task` | `createTask`、`updateTask`、`moveTask`、`deleteTask`、`restoreTask`、`cancelTask`、`archiveTask`、`orderTasks`、`mergeTasks`、`purgeTask` | 常规；`purgeTask` 敏感 |
| `milestone` | `createMilestone`、`updateMilestone`、`deleteMilestone` | 常规 |
| `view` | `createView`、`renameView`、`updateView`、`deleteView` | 常规 |
| `block` | `createBlock`、`updateBlock`、`deleteBlock` | 常规 |

输入既不包含由 Host 从传输层取得的操作者，也不包含属于 `workspace/act` 选项的 `force`。名称是普通字符串，文案由客户端本地化。日期字段是自 1970-01-01 起的整数 UTC 天数，时段的 `from` 和 `to` 是当天的小时数。

智能体调用 `createSchedule` 和 `createAutomation` 创建的规则默认停用，即使工具以成员身份操作也一样。工作区在编辑、切换开关、删除和手动运行时传递 `byAgent`。规则须由成员亲自开启，已开启的规则须由成员先停用才能交给智能体修改。会话工具保存、删除停用规则或使规则在定时和事件列表之间移动时，工作区通过 `onDraftChange` 刷新对应空间。

`createSchedule` 和 `updateSchedule` 接受中文或英文的 `every`：每天、工作日、指定星期或每月某日（均可带 `HH:MM`，缺省为 09:00），以分钟或小时计的间隔，或五字段 cron 表达式。时刻依次采用 `triggerSpec` 中给出的时区或 UTC 偏移量（偏移量 0 表示 UTC）、编辑器发送的 `timeZone`，以及自动化引擎的 `scheduleTimeZone`（默认为 Host 系统时区）。其他文本以 `automation.invalid` 拒绝。根据负责人和指令生成智能体动作时，`automationTokenBudget` 默认为每次触发共 65,536 个输入和输出令牌。显式指定的动作沿用其自身限制。

定时规则与事件自动化使用规则修订号和引擎已提交的运行变更计数。列表、详情与变更流共用同一版本号，即使历史页已显示最近 20 条运行记录，完成状态仍会更新。未提供计数器的引擎仅在连接期间跟踪运行变更。

`deleteProject` 和 `deleteTask` 把已计划的日历时段报告为 `in-use` 绑定。带 `force` 时会级联：删除项目会废弃其任务（`trashedWith`）、取消其时段（`canceledWith`）并废弃其里程碑，`restoreProject` 恰好恢复这些内容。删除任务会解除其时段并从其他任务的 `blockedBy` 列表中移除它。强制删除的智能体需要先询问成员，这与工作区领域对所有带绑定动作的处理一致。

任务带有 `blocked` 标记且未完成、未取消时计为受阻。添加阻塞链接或阻塞项重新打开时，若仍有未完成的阻塞项则置位；最后一个未完成的阻塞项关闭后清除；以 `blocked: false` 记录的链接不计入。

类型为 `run` 的计划 `block` 会在其时间自动启动，并以计划者（`by`）的身份执行。带 `block` 的 `startRun` 会立即启动它，已有运行的条目会以 `run.already-started` 拒绝。启动后的条目采用其运行的真实时间；重复条目的某一次会成为独立条目，其 `plan` 指向该重复条目。每一次只尝试一次。未能启动，或超过计划时间 `plannedRunLateMinutes` 分钟的运行会留在日历上供手动启动，并在计划者的收件箱中报告。

`orderTasks` 保存智能体处理等待任务的顺序（`queueRank`）；智能体集群的队列和智能体读取同一顺序。

`CAN-142` 这样的任务键来自每个空间的计数器，不会重复发放。`createTask` 可接收显式键用于填充数据，计数器随之越过该键。

`createProject` 和 `createTask` 写入 `createdAt`，在同一 Space 内严格递增，客户端据此按创建顺序列出项目和任务。会话轮次结束某个运行时，该运行保存从这一轮读取的 `result`：最后一段助手文本、`workspaceChanges` 给出的改动文件及行数、这一轮交付的文件，以及最近一次测试结果。Host 没有记录的字段不会出现。`updateRun` 记录成员填写的验收依据 `acceptance`，`startRun` 可在任务提示词中附带 `note`。带 `note` 启动的运行只由收到该消息的回合结束；若消息被丢弃或智能体先结束，运行停止；若之后读到该消息，运行继续。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/schema.ts`](src/schema.ts) | 行模式和 `workspace_work` 存储域 |
| [`src/automations.ts`](src/automations.ts)、[`src/cadence.ts`](src/cadence.ts) | 对接 `ctx.automations` 的定时任务与自动化桥接，以及计划文本解析器 |
| [`src/kernel.ts`](src/kernel.ts) | 类型适配器、带检查的多行写入、行访问 |
| [`src/projects.ts`](src/projects.ts)、[`src/tasks.ts`](src/tasks.ts)、[`src/planning.ts`](src/planning.ts) | 类型与动作 |

每个动作先根据读到的行做计划，再在一个存储事务中写入它改动的所有行，事务先检查每一行是否仍是计划时的修订号。并发写入会变成带 `work.changed` 的 `invalid` 结果，而不会丢失更新。每个被写入的行修订号加一，删除报告下一个修订号，因此工作区领域的撤销检查能区分之后的写入。

撤销是与活动行一起保存的逆动作。更新保存带旧值的补丁，创建保存对应的清除，删除保存修订号越过删除点的创建。删除任务会恢复任务本身，但不恢复被解除的时段和依赖链接，`mergeTasks` 没有撤销。

存储是 `workspace_work` 存储域，版本 2，包含 `project`、`task`、`milestone`、`view`、`block`、`rule_meta` 和 `counter` 表。`rule_meta` 保存引擎规则不记录的内容：选定的负责人与指令，以及计划或事件的原文。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [工作区领域](../workspace-domain/README.zh.md) — 注册表、权限、活动、撤销和 Remote。
- [客户端工作区存储](../client-workspace-store/README.zh.md) — 读取这些类型的浏览器缓存。

<a id="model-experience"></a>
## 模型体验

间接影响，通过读取工作实体的空间和智能体工具；工作模块不增加模型输入。

#### KV 缓存影响

无关；本包不向模型请求贡献内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **空间页面。** 项目和任务存放在工作表中，而非空间页面，因此空间任务状态机、运行和验收暂不适用。对接空间任务记录的适配器延期。
- **缺少绑定。** 运行、会话、定时和自动化尚未作为绑定报告，删除级联也不会停止它们，因为它们的所属方还没有注册工作绑定提供者。
- **标签。** 标签是工作区领域的 `label` 类型。合并、重新着色，以及从任务和已保存视图中移除标签延期。
- **成员。** 负责人、成员和指派人不与 people 类型核对。
- **时区。** 日期是不带时区的日历日编号，计划运行按 Host 所在时区启动。日历的空间时区延期。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
