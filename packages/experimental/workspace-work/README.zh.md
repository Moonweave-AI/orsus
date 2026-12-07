---
description: "工作区领域的工作模块：项目、任务、里程碑、已保存视图和日历时段，以及设计实验室的各项动作。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workspace-work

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

在 `ctx.workspaceDomain` 和 `ctx.storageDomain` 之后挂载本包。组织 profile 会挂载它。它没有配置项。

```yaml
- name: '@moonweaveai/cantilune-experimental-workspace-work'
```

### 类型与动作

| 类型 | 动作 | 权限 |
|---|---|---|
| `project` | `createProject`、`renameProject`、`updateProject`、`archiveProject`、`deleteProject`、`restoreProject`、`purgeProject` | 常规；`purgeProject` 敏感 |
| `task` | `createTask`、`updateTask`、`moveTask`、`deleteTask`、`restoreTask`、`cancelTask`、`archiveTask`、`mergeTasks`、`purgeTask` | 常规；`purgeTask` 敏感 |
| `milestone` | `createMilestone`、`updateMilestone`、`deleteMilestone` | 常规 |
| `view` | `createView`、`renameView`、`updateView`、`deleteView` | 常规 |
| `block` | `createBlock`、`updateBlock`、`deleteBlock` | 常规 |

输入是实验室的输入，去掉由 Host 从传输层取得的操作者，也去掉属于 `workspace/act` 选项的 `force`。名称是普通字符串，文案由客户端本地化。日期字段是自 1970-01-01 起的整数 UTC 天数，时段的 `from` 和 `to` 是当天的小时数。

`deleteProject` 和 `deleteTask` 把已计划的日历时段报告为 `in-use` 绑定。带 `force` 时会级联：删除项目会废弃其任务（`trashedWith`）、取消其时段（`canceledWith`）并废弃其里程碑，`restoreProject` 恰好恢复这些内容。删除任务会解除其时段并从其他任务的 `blockedBy` 列表中移除它。强制删除的智能体需要先询问成员，这与工作区领域对所有带绑定动作的处理一致。

`CAN-142` 这样的任务键来自每个空间的计数器，不会重复发放。`createTask` 可接收显式键用于填充数据，计数器随之越过该键。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/schema.ts`](src/schema.ts) | 行模式和 `workspace_work` 存储域 |
| [`src/kernel.ts`](src/kernel.ts) | 类型适配器、带检查的多行写入、行访问 |
| [`src/projects.ts`](src/projects.ts)、[`src/tasks.ts`](src/tasks.ts)、[`src/planning.ts`](src/planning.ts) | 类型与动作 |

每个动作先根据读到的行做计划，再在一个存储事务中写入它改动的所有行，事务先检查每一行是否仍是计划时的修订号。并发写入会变成带 `work.changed` 的 `invalid` 结果，而不会丢失更新。每个被写入的行修订号加一，删除报告下一个修订号，因此工作区领域的撤销检查能区分之后的写入。

撤销是与活动行一起保存的逆动作。更新保存带旧值的补丁，创建保存对应的清除，删除保存修订号越过删除点的创建。删除任务会恢复任务本身，但不恢复被解除的时段和依赖链接，`mergeTasks` 没有撤销。

存储是 `workspace_work` 存储域，版本 1，包含 `project`、`task`、`milestone`、`view`、`block` 和 `counter` 表。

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
- **未注册。** `run`、`schedule`、`automation`、`comment` 和 `attachment` 动作、`startRun`、`stopRun`、`runNow` 以及通用 `purge` 延期给各自所属方。
- **成员。** 负责人、成员和指派人不与 people 类型核对。
- **时区。** 日期使用 UTC；日历的空间时区延期。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
