---
description: "面向常驻智能体的心跳 v2：章程 heartbeat 小节、轻量 tick 上下文、静默确认、忙碌时延后、五类议程与闲置预算。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-heartbeat

[English](README.md) | 中文

## 概述

常驻智能体按自己的节奏醒来，查看一份简短议程，只在有事需要人处理时才发言。章程的 `heartbeat` 小节设置间隔、抖动、活跃时段、静默时段、检查清单与闲置预算份额。每个 tick 只带轻量上下文，不带该智能体的历史。没有发现时 tick 静默结束，智能体忙碌时跳过 tick，闲置花费止于每日额度。当常驻智能体应在无人提示时检查承诺、为事件做准备并维护笔记时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`runNow(residentId)` 在间隔之外查看一次；职责准入仍应用每日上限和暂停。以 `NEEDS YOU:` 开头的回复在该次记录上保存为 `needsPerson` 和 `summary`，并作为问题发到收件箱。`dreamerAutoEnabled`（默认 `true`）控制主动运行的 Dreamer；组织配置将其关闭。

### 何时选择

当常驻智能体需要一套无事发生时成本很低的例行检查时选择本包。在 `@moonweaveai/orsus-experimental-duty`、`@moonweaveai/orsus-experimental-resident` 与 `@moonweaveai/orsus-storage-domain` 之后加载。挂载 `@moonweaveai/orsus-experimental-memory` 时，本包会读取记忆。常驻智能体只有在章程含 `heartbeat` 小节，且含一个带 `heartbeat` 触发器、话题键模板为 `{topicHint}` 的职责时才运行 tick。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-heartbeat'
  config:
    intervalMinutes: 30
    jitterMinutes: 5
    idleBudgetShare: 0.2
    dailyIdleCapUsd: 1
```

前四个字段为常驻智能体省略的章程字段补默认值；其余字段适用于所有常驻智能体。[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-heartbeat)列出全部可接受字段，未知键在加载时失败。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `intervalMinutes` | `30` | 章程小节省略 `intervalMinutes` 时 tick 之间的分钟数。 |
| `jitterMinutes` | `5` | 每个间隔上附加的最大随机延迟；必须小于间隔。 |
| `timeZone` | `UTC` | 章程未指定时，活跃时段、静默时段与日界线所用的 IANA 时区。 |
| `idleBudgetShare` | `0.2` | 闲置 tick 可花费的章程每日成本与 token 上限的份额。 |
| `dailyIdleCapUsd` | 无 | 每个常驻智能体的每日闲置上限（美元）；取它与章程份额中较小者。 |
| `maxAgendaItems` | `12` | 单个 tick 的最大议程条目数；靠后的类别先被截掉。 |
| `contextTokenBudget` | `1500` | tick 中记忆包的估算 token 数。 |
| `memoryLimit` | `8` | 记忆编译考虑的候选事实与片段数。 |
| `notesMaxChars` | `2000` | tick 中工作笔记摘录的最大长度。 |
| `reflectAfter` | `21:00` | 过了该本地时间后，每日回顾条目到期。 |
| `retentionDays` | `30` | 已存储 tick 记录的保留天数。 |
| `episodeMaxChars` | `4000` | 作为记忆片段存储的回顾的最大长度。 |
| `topicHint` | `heartbeat` | tick 事件的话题提示；心跳职责的话题键模板以 `{topicHint}` 读取它。 |

### 章程小节

```yaml
heartbeat:
  intervalMinutes: 30
  jitterMinutes: 5
  timeZone: Asia/Shanghai
  activeHours: { start: '08:00', end: '22:00' }
  quietHours:
    - { start: '12:00', end: '13:00' }
  checklist:
    - Look for urgent mail
    - Check the commitments due today
  idleBudgetShare: 0.2
```

所有字段均可省略，空的 `heartbeat: {}` 以插件默认值开启例行检查。时间为 `HH:MM`；起点晚于终点的时段跨越午夜。该小节是受保护的章程字段：修改它的修订需要所有者批准。`checklist` 最多 24 项，每项最多 280 个字符。

### 添加议程条目

```ts
import type { Context } from '@moonweaveai/cordis'
import '@moonweaveai/orsus-experimental-heartbeat'

declare const ctx: Context

ctx.effect(() => ctx.heartbeat.registerAgenda('check', {
  name: 'inbox',
  collect: async resident => [{ kind: 'mail', summary: '3 unread mails', ref: `inbox:${resident}` }],
}), 'inbox.agenda')
```

五个类别为 `check`（承诺与收件箱）、`prepare`（即将开始的事件）、`maintain`（日常维护）、`learn`（待阅读材料）与 `reflect`（每日回顾，由插件在 `reflectAfter` 之后自行添加）。`ctx.heartbeat.registerBusyProbe` 添加跳过 tick 的理由，例如正在进行的接管。`ctx.heartbeat.ticks(resident)` 列出已存储的 tick，`ctx.heartbeat.idleBudget(resident)` 报告当天的额度与花费。

<a id="understand-the-implementation"></a>
## 理解实现

插件持有一个 duty 心跳源并包装它的钩子。对每个符合条件的常驻智能体的每次心跳，依次执行：

1. **时段。** 在活跃时段之外或静默时段之内，tick 延后到时段变化时。
2. **职责。** 章程没有心跳职责时记录 `misconfigured`，并按每个修订只记录一次警告。
3. **忙碌。** 常驻智能体有其他话题的打开工作线程、其他话题的排队职责、仍在运行的心跳轮次，或已注册的探针报告忙碌时，tick 延后。心跳线程本身不算忙碌。
4. **闲置预算。** 额度取章程 `dailyCostLimitUsd` 乘以份额与 `dailyIdleCapUsd` 中较小者，以及 `dailyTokenLimit` 乘以份额。花费是 duty 账本中心跳事件自本地午夜起的用量。已花金额达到额度，或没有任何上限约束该常驻智能体时，tick 延后到下一个本地午夜。
5. **议程。** 五个类别的提供者按类别顺序运行，列表截断到 `maxAgendaItems`。议程为空时记录一次静默 tick，不打开线程，也不调用模型。
6. **轻量上下文。** tick 载荷含检查清单、议程、最新工作笔记，以及由清单与议程编译的记忆上下文。提供方生成上下文时，载荷会使用该文本。智能体已放入其上级收件箱的问题与审批会列为待答复，因此它不会重复提问；仅有待答复的问题不会触发 tick。载荷不含章程文本与历史；心跳线程在单一话题下有自己的会话。该会话标记为自动化工作，以智能体命名，并记在智能体的上级名下，因此会出现在此人的工作列表中。
7. **准入。** duty 不经分诊与记忆召回直接准入 tick，因为议程已由代码决定。准入仍可丢弃或延后它，tick 记录保留该原因。
8. **结果。** 轮次结束时，恰为 `nothing-to-report` 的回答是静默确认；其他回答是留在心跳线程中的报告，被中止的轮次记为 `dropped`。

tick 存储在 `heartbeat_state` 存储域（版本 1；表 `ticks` 与 `residents`）。在线程中运行过的 tick 还会向该会话追加可忽略的 `heartbeat/tick` 事件，客户端可用 `foldHeartbeatTicks` 折叠连续的静默 tick。`tests/simulation/seven-day-report.txt` 的七天报告展示了这些规则在假时钟上产生的计数。

<a id="further-exploration"></a>
## 延伸阅读

- [心跳子系统](../../../docs/subsystems/heartbeat.zh.md)说明记录、结果与错误码。
- [Duty](../duty/README.zh.md) 负责准入以及本包配置的心跳源。
- [Resident](../resident/README.zh.md) 负责章程小节。

<a id="model-experience"></a>
## 模型体验

### 心跳 tick

#### 模型看到什么

心跳线程中的一条已记录用户消息，开头写明智能体为何查看以及时间（`Scheduled look, <时间>.`，或引发查看的变更），随后是“无事可做时恰好回答 `nothing-to-report`”的指示、检查清单、按类别分组的议程、工作笔记与记忆事实。议程摘要、笔记与记忆文本被标注为不可信数据。duty 触发框架由 duty 像对待任何触发器一样添加。

#### Token 影响

议程为空的 tick 不消耗 token。否则 tick 增加载荷（检查清单、最多 `maxAgendaItems` 行、至多 `notesMaxChars` 的笔记、至多 `contextTokenBudget` 估算 token 的记忆）以及每个 tick 一条简短回复。闲置花费受每日额度约束。

#### KV 缓存影响

载荷每个 tick 都变化，因此只有系统提示词与心跳线程更早的轮次可复用。本包不修改系统提示词，也不修改更早的消息。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **仅由代码产生的 tick 不在会话中。** 延后的 tick、配置错误的章程与空议程只存储在 `heartbeat_state`，因为写入线程会启动该常驻智能体的环境。只有在线程中运行过的 tick 才追加 `heartbeat/tick`。
- **心跳线程占用名额。** 线程打开期间计入该常驻智能体的 duty `maxConcurrentThreads` 上限。
- **尚无接管信号。** 仓库中没有可读取的接管状态，因此本包提供 `registerBusyProbe` 但不注册任何探针。
- **对话视图未改动。** `foldHeartbeatTicks` 折叠连续的静默 tick，但目前没有客户端组件使用它。
- **Duty 心跳键。** duty 插件的 `heartbeatMinutes` 与 `heartbeatJitterMinutes` 不配置本包；Host 把值传给某个源，而本插件用自己的 `Config` 构建自己的源。
- **闲置花费读取自 duty 账本。** 账本在每个轮次后记录用量，因此运行中的轮次可能越过额度，被账本保留期移除的行的花费不被计入。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
