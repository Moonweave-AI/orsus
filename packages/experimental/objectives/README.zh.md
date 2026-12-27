---
description: "目标树：带负责人和参与者的目标，以及取值跟随绑定记录的关键结果。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-objectives

[English](README.md) | 中文

## 概述

`ctx.objectives` 保存一棵目标树（每个目标有一位负责人和可选的参与者），以及衡量目标的关键结果。关键结果要么手工记录，要么绑定到记录：由解析器计算其取值，适配器报告变化时以及按定时器，服务都会刷新它。当常驻成员和人需要共享的、可衡量的目标，且数值无需有人重新录入就能更新时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

签到与手动更新的数值历史保留授权成员。智能体使用用户身份写入时，可选的 `agentAuthored` 字段将这些记录与用户手动更新区分开。发布草稿会保留该字段。

### 何时使用

当一个工作区陈述了目标、将其拆成多个目标，并希望每个目标的进度由关键结果计算得出时，选用本包。其他包调用该服务。本包不注册模型工具，也不注册解析器；由了解记录所在位置的适配器注册解析器。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-objectives'
  config:
    refreshMinutes: 15
```

插件需要 `storageDomain`。每个字段都有默认值。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `refreshMinutes` | 15 | 每次刷新全部已绑定关键结果的间隔分钟数，范围 1 到 35791。 |
| `refreshConcurrency` | 4 | 同时解析的已绑定关键结果数上限，范围 1 到 32。 |
| `resolveTimeoutSeconds` | 30 | 解析器读取被中止前允许的秒数，范围 1 到 3600。 |
| `maxDepth` | 6 | 目标树的最大层数，范围 1 到 32。 |
| `maxObjectives` | 500 | 工作区最多可保存的目标数。 |
| `maxKeyResultsPerObjective` | 20 | 一个目标最多可拥有的关键结果数。 |
| `maxParticipantsPerObjective` | 50 | 一个目标最多可列出的参与者数，1 到 500。 |
| `maxProjectsPerObjective` | 20 | 单个目标最多可关联的项目数，范围 1 到 200。 |
| `maxCheckInsPerObjective` | 200 | 单个目标最多可保存的检查点数（含草稿），范围 1 到 1000。 |
| `maxHistory` | 200 | 每个关键结果保留的历史点数上限，最旧的先丢弃。 |

### 使用服务

该服务是供受信任的 Host 插件使用的进程内能力。可能改动人类所设内容的操作，把执行操作的成员（`MemberRef`）作为参数；本包信任调用方传入真实的执行者。

| 成员 | 用途 |
|---|---|
| `createObjective` / `updateObjective` / `removeObjective` / `objective` / `objectives` | 管理目标树。`createObjective` 还可以把关键结果与目标一起存储，要么全部存储，要么都不存储。删除只作用于没有子目标且没有关键结果的目标。 |
| `createKeyResult` / `updateKeyResult` / `removeKeyResult` / `keyResult` / `keyResults` | 管理关键结果。读取结果包含计算出的 `progress`。 |
| `recordValue` | 记录手工关键结果的取值。已绑定的关键结果会以 `key-result-bound` 拒绝。 |
| `postCheckIn` / `publishCheckIn` / `removeCheckIn` / `checkIn` / `checkIns` | 目标级检查点：作者、文字、当时评估的信心和时间。 |
| `progress` / `tree` | 读取目标的进度，或读取带进度与关键结果的嵌套树。 |
| `registerResolver(kind, resolver)` | 注册 `task-rate` 或 `record-aggregate` 绑定的解析器，返回注销函数。每种类型只能有一个解析器。 |
| `refresh` / `refreshAll` / `notifyChanged` | 重新计算一个关键结果、全部已绑定关键结果，或受某个来源或范围变化影响的关键结果。 |

关键结果的目标为 `number`（`start`、`goal`，可选 `unit`）、`currency`（`start`、`goal`、ISO `currency`）、`boolean` 或 `task-rate`。绑定为 `manual`、`task-rate`（一个任务 `scope`）或 `record-aggregate`（一个 `source`、取值为 `count`、`sum`、`avg`、`min` 或 `max` 的 `op`、除 `count` 外每种 op 都需要的 `property`，以及至多 16 项的相等 `filter`）。`boolean` 目标只接受手工绑定，`task-rate` 目标只接受手工或 `task-rate` 绑定，`number` 与 `currency` 目标接受手工或 `record-aggregate` 绑定。

解析器返回 `{ value, sampledAt }`，来源已消失时返回 `{ missing: true }`，对空集合求比率时返回 `{ denominator: 0 }`。本包不依赖任何 Space 或 project-graph 包；由适配器提供解析器，并在匹配的记录变化时调用 `notifyChanged({ kind: 'source', source })` 或 `notifyChanged({ kind: 'scope', scope })`。

`participants` 列出负责人之外的贡献者。服务会去掉重复项和负责人，不保存空列表，并拒绝超过 `maxParticipantsPerObjective` 的列表；更新会替换整个列表。服务不检查参与者是否仍是成员，成员资格规则由调用方执行。`projects` 列出目标关联的 Space 项目页面。服务会去掉重复项，不保存空列表，并拒绝超过 `maxProjectsPerObjective` 的列表；更新会替换整个列表。本包不依赖 Space，因此不检查页面是否存在或是否为项目，由调用方校验 id。目标级检查点是成员写下的状态说明。发布一条检查点时，同一事务会把目标的信心设为该检查点评估的信心。草稿（智能体写下、等待成员确认的检查点）在 `publishCheckIn` 应用其信心之前不改变任何内容。`removeCheckIn` 删除已发布的检查点或丢弃草稿，信心保持不变；智能体不能删除人写的检查点。删除目标会一并删除它的检查点。`checkIns` 按时间从新到旧列出。`description` 保存最多 2000 个字符的自由文本；空白或 `null` 的描述不会被保存。每个关键结果视图带有 `lastChange`：写入其最新值的成员或绑定，或最后一次编辑其定义的成员，以及时间。负责人信心判断随各自记录保存。记录进展时，填写备注即可留下历史点，即使数值没有变化。归档叶子目标会从活动目标树中隐藏该目标并保留其关键结果。恢复会保留原状态和信心判断。`createdBy` 记录目标的创建者。`trashed: true` 把目标移入回收站但不删除任何记录：写入 `trashedAt`，`tree` 像对待归档目标一样不再列出它，`trashed: false` 再把它取出。有子目标的目标不能移入回收站。写入方可在存储事务内对当前目标重新校验授权。

<a id="understand-the-implementation"></a>
## 理解实现

### 进度

数值或货币类关键结果的进度为 `clamp((current - start) / (goal - start), 0, 1)`；当目标值等于起始值时，`current` 达到目标即为完成。布尔类关键结果为 0 或 1，任务完成率类关键结果为其取值限制在 0 到 1 之间。目标的进度是其关键结果进度的加权平均（权重为正数，默认 1），没有关键结果时为 0。子目标不参与父目标的进度。

### 关键结果状态

| 状态 | 含义 | 进度 |
|---|---|---|
| `ok` | `current` 是真实取值。 | 取自 `current`。 |
| `no-data` | 已绑定的关键结果尚无读数，或分母为 0。 | 0 |
| `source-missing` | 绑定的来源已消失。`current` 保留最后的取值。 | 取自最后的取值。 |

读数必须恰好是 `{ value, sampledAt }`、`{ missing: true }` 或 `{ denominator: 0 }`，且只看自有属性；其他形式、非有限值、量级超过 10^12 的取值或目标边界，或比服务时钟晚一天以上的 `sampledAt`，都会以 `binding-invalid-reading` 拒绝。权重至多为 10^6，绑定文本至多 200 个字符，因此进度始终是 0 到 1 之间的有限数。早于已存最新采样的取值不会被应用，相同采样时间不会替换已存取值，取值相同而采样时间更新时只推进已存采样时间；前两种情况仍会推进刷新标记。若某次刷新的开始时间早于已提交的最新刷新，其任何读数（包括 `missing` 与 `denominator: 0`）都会被忽略，因此较慢的刷新无法覆盖更新的结果。刷新先按开始时间排序，再按每个服务内的开始计数排序，因此同一毫秒开始的两次刷新仍有确定顺序。每个有效读数即使没有改变取值和状态，也会推进这个已存标记；已存的开始时间不会超过写入时间；晚于当前时钟的已存开始时间表示时钟被拨回，不被信任，因此不会挡住之后的刷新。重启后的服务用时钟为计数器取初值。更改绑定会清除已存的采样时间与刷新开始时间。

### 刷新

`refresh`、`refreshAll`、`notifyChanged` 与定时器共用同一条路径。同一关键结果的刷新逐次运行：运行期间提出的请求会等待当前刷新，且这段时间内的所有请求共用一次后续运行，因此同一关键结果的两次解析器读取不会重叠。解析器在写入队列之外运行，受 `resolveTimeoutSeconds` 限制并带有 `AbortSignal`；结果在一次存储事务中应用，事务先重新读取该关键结果。若读取期间该关键结果被删除或其绑定被更改，结果为 `superseded`，不写入任何内容。解析器失败、缺少解析器或读数无效，会作为带类型错误的 `failed` 结果返回，并保持关键结果不变；定时器会记录日志。存储失败会重新抛出。只有取值或状态变化时，历史才会增加一个点。

### 权限

每个定义（`target`、`weight`、`binding`）都记录 `setBy`。智能体不能更改或删除人类设定的定义，会收到 `authority-denied`；人类可以覆盖智能体的定义，该定义随后变为人类设定。只有服务写入已绑定关键结果的 `current`。

### 目录树

一个目标至多有一个父目标。放置时检查父目标存在、目标不会成为自己的祖先，并且该目标及其子树不超过 `maxDepth`。记录数受 `maxObjectives` 与 `maxKeyResultsPerObjective` 限制。所有检查与写入都在一次存储事务中完成，因此并发写入不会同时越过限制。

### 存储

`objective` 域包含 `objectives`、`key_results`、`check_ins` 和 `north_stars`。早于 `check_ins` 与 `description` 写入的存储可原样打开（该表初始为空，字段可选），因此域版本保持为 1；更早的发布在重写该存储单元时会丢弃 `check_ins`。使用单个域可使删除与重新绑定保持原子性。服务既不读取也不写入 `north_stars`；该表仍保留声明，因为 JSON 存储后端按已声明的表重写整个域，删除声明会抹掉早期版本保存的行。

<a id="further-exploration"></a>
## 延伸阅读

- [`org`](../org/README.zh.md) 提供目标可归属的圈子 id。

<a id="model-experience"></a>
## 模型体验

<a id="objective-records"></a>
### 目标记录

<a id="what-the-model-sees"></a>
#### 模型看到的内容

本包不增加提示文本、工具声明或 Session 事件。宿主代码调用 `ctx.objectives`；之后向模型暴露目标的包会各自记录自己的界面。

<a id="token-effect"></a>
#### 词元影响

模型请求不会因为本包增加词元。

<a id="kv-cache-effect"></a>
#### KV 缓存影响

本包不改变模型请求，因此不会改动已经可以复用的提示前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 本包不附带解析器。在适配器注册 `task-rate` 与 `record-aggregate` 解析器之前，已绑定的关键结果保持 `no-data`，`refresh` 报告 `no-resolver`。
- 解析器失败只能在刷新结果和日志中看到。关键结果不记录最近一次失败。
- 布尔类关键结果不能绑定。
- 删除目标前，需要先删除它的关键结果和子目标。
- 目前没有任何机制把项目与关键结果关联起来。

### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
