---
description: "仪式模板与调度：每日站会、周会、月会、迭代、作战室与复盘。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-rituals

[English](README.md) | 中文

## 概述

`ctx.rituals` 保存仪式定义，按各自的日程运行，并投递每次运行的每个阶段：常驻成员通过 `ctx.duties` 收到 `routine` 触发，人类在 `ctx.humanInbox` 收到一条收件箱条目。本包为七种仪式提供模板：每日站会、周会、月度目标会、迭代规划、迭代评审、作战室（事件）与复盘。当一个圈子的工作需要定期、有记录的会议，且希望常驻成员无需有人发起就自行参加时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当同一圈子的常驻成员需要在固定时间开站会、评审或复盘，或需要由人启动作战室并立即拉入常驻成员时，选用本包。其他包调用该服务。本包不注册模型工具。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-rituals'
  config:
    ownerPrincipal: owner
    defaultTimeZone: Asia/Shanghai
```

插件需要 `storageDomain`、`humanInbox`、`duties`、`org` 和 `residents`。只有当常驻成员的某项职责带有 `routine` 触发，且其 `config` 为空或为 `{ source: 'rituals' }` 时，才会收到仪式；否则准入会以 `no-route` 丢弃该投递，并向所有者发出提醒。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ownerPrincipal` | 必填 | 某个阶段无法送达成员时，接收提醒的人类主体。 |
| `defaultTimeZone` | `UTC` | 模板日程使用的 IANA 时区。无效时区会在加载时失败。 |
| `standupLines` | 3 | 每位站会参与者写下的行数。 |
| `facilitatorDelayMinutes` | 30 | 从仪式时刻到主持人阶段的分钟数，范围 0 到 1440。 |
| `sprintWeeks` | 2 | 迭代规划、迭代评审与复盘两次发生之间的周数。 |
| `standupTime` | `09:30` | 周一至周五站会的本地 `HH:mm`。 |
| `weeklyReviewTime` | `16:00` | 周五周会的本地时间。 |
| `monthlyObjectivesTime` | `10:00` | 每月第一天评审的本地时间。 |
| `sprintPlanningTime` | `10:00` | 迭代第一个周一规划会的本地时间。 |
| `sprintReviewTime` | `15:00` | 迭代最后一个周五评审会的本地时间。 |
| `retroTime` | `16:00` | 迭代最后一个周五复盘的本地时间。 |
| `catchUpMinutes` | 60 | 启动时，距今不超过该时长且没有运行记录的时刻仍会运行。 |
| `maxParticipants` | 24 | 一个仪式最多的参与者数。 |

### 使用服务

`defineFromTemplate(kind, { circleId })` 按该类型的模板保存仪式。参与者默认取圈子各角色的当前任职者，主持人默认取 `ctx.org.coordinatorOf`。`define` 保存完整指定的仪式。两者在写入前都会校验日程、页面模板和每个成员，并计算首次发生时刻。日程计算失败时不会保存定义。

该服务是供可信 Host 插件使用的进程内能力。`define`、`defineFromTemplate`、`setEnabled`、`remove` 和 `registerActionSink` 不接收操作者，也不检查调用者身份。调用者须在向用户开放这些操作前完成授权。

| 成员 | 作用 |
|---|---|
| `templates` / `template` | 读取各类型默认的日程、页面与阶段。迭代日程以调用当天为锚点日期。 |
| `define` / `defineFromTemplate` / `ritual` / `rituals` | 保存和读取仪式定义。 |
| `setEnabled` / `remove` / `nextOccurrence` | 暂停调度，删除仪式及其暂缓决策并关闭其未结束的运行，或读取下一次调度时刻。 |
| `start(id, reason)` | 立即开启一次运行。作战室就这样启动，任何类型都可以用。 |
| `run` / `runs` | 读取一次运行，或按时间从早到晚读取某个仪式的运行。 |
| `parkDecision` / `logDecision` | 把一项 `org` 决策留到下次评审，或记录运行中做出的决策。 |
| `recordItem` / `closeRun` | 通过行动出口登记阻塞项或复盘行动项，或关闭一次运行。 |
| `registerPreRead` / `registerActionSink` | 让其他包添加预读分节，并把条目变成任务或章程提案。 |

日程类型有 `weekly`（ISO 星期几）、`every-weeks`（某个星期几，从 `anchorDate` 所在周起计）、`monthly`（1 到 28 日）和 `manual`。`every-weeks` 的 `intervalWeeks` 范围为 1 到 52，首次发生时刻不会早于锚点日期，未来的锚点也同样适用。时间是显式 IANA 时区中的 `HH:mm`。落在夏令时空档内的时间在下一个有效时刻运行，重复出现的时间取较早的一次。

页面模板可使用 `{{date}}`、`{{ritual}}`、`{{circle}}`、`{{lines}}`、`{{participants}}` 和 `{{facilitator}}`。未知占位符会在 `define` 时失败。

<a id="understand-the-implementation"></a>
## 理解实现

### 阶段

每种类型有两个阶段，偏移量相对于仪式时刻。

| 类型 | 参与者 | 主持人 |
|---|---|---|
| `standup` | 0 时：写下配置行数的内容 | 延迟后：把阻塞项收集为任务 |
| `weekly-review` | 延迟后：回应预读 | 0 时：编制预读与决策日志 |
| `monthly-objectives` | 延迟后：回应预读 | 0 时：编制预读 |
| `sprint-planning` | 0 时：写下产能与承诺 | 延迟后：写下目标与待办 |
| `sprint-review` | 0 时：汇报已交付与未交付的工作 | 延迟后：汇总并列出后续事项 |
| `incident` | 0 时：加入并写下已知情况 | 0 时：打开页面、分配角色、发布第一次更新 |
| `retro` | 0 时：按 MAST 标题写下记录 | 延迟后：把行动项记录为任务或章程提案 |

周会和月会的预读先列出该仪式中 `ctx.org` 尚未接受或否决的暂缓决策，再按已注册的提供者逐个分节。抛出错误的提供者会显示为一行 `unavailable`，并记录该失败。预读文本放在 `untrusted-data` 围栏中：换行被展平，反引号被转义，每个标题或数据行最多 512 个字符，每节连同标题和列表标记最多 4096 个字符。人类以收件箱 `brief` 收到预读；站会等其他人类条目为 `reminder`，作战室条目为 `alert`。

### 存储

`ritual` 域含三张表：`rituals`、`runs` 和 `parked`。运行以仪式 id 和计划时刻为键，因此重启或重复计时器不会让同一时刻运行两次。运行保存渲染后的页面、每个阶段的进度与逐成员结果、决策日志和条目。有阶段未完成时运行为 `open`，最后一个阶段投递后为 `delivered`，`closeRun` 之后或其仪式被删除时为 `closed`。

### 投递与失败

常驻成员的投递通过 `ctx.duties.deliver` 发出，是类型为 `routine`、信任级别 `internal`、来源 `rituals`、只指向一名常驻成员的 `TriggerEvent`，去重键由运行、阶段与常驻成员组成。准入结果为激活或合并算作已送达；`deferred` 如实记录，该阶段被标为已投递，且该投递永不重试；`dropped` 和抛出的错误会被记录，并通过收件箱提醒 `ownerPrincipal`。一个成员失败不会阻止其他成员。无法发出的提醒会写入日志。

启动时，引擎会运行 `catchUpMinutes` 内错过且不早于仪式创建时间的时刻，恢复未结束的运行（已到期的阶段立即投递，较晚的阶段设定计时器），并为每个启用的仪式设定计时器。恢复时，某个仪式或未结束运行的失败会被记录，其他记录继续处理；失败记录保留，等待修复或下次重启。重设计时器失败会被记录，该仪式在重启或重新启用前不再调度。时钟跳过多次发生时刻时，仅运行下一次待处理的时刻；其余错过的时刻等待重启补跑。超过时钟最大延迟的计时器分段重设。写入逐个执行，阶段投递期间准入处理会占用队列。

### 复盘条目

`recordItem` 需要已注册的行动出口。复盘条目需要一个 MAST 类别：`specification`、`inter-agent-misalignment` 或 `verification`。只有复盘条目可以是 `charter-proposal`。出口创建任务或提案并返回引用；出口成功后，条目才会存入运行。

<a id="further-exploration"></a>
## 延伸阅读

- [`duty`](../duty/README.zh.md) 准入 `routine` 触发，并决定常驻成员是否据此行动。
- [`human-inbox`](../human-inbox/README.zh.md) 接收人类条目和所有者提醒。
- [`org`](../org/README.zh.md) 提供圈子成员、协调者，以及留待评审的决策。

<a id="model-experience"></a>
## 模型体验

### 仪式触发

#### 模型看到什么

本包不增加工具声明，也不增加 Session 事件。被准入的常驻成员每个阶段收到一条来源类型为 `duty-trigger` 的 `user/message`，其中写明仪式、时刻、阶段、指令、渲染后的页面，以及周会和月会中标注为数据而非指令的预读。

#### Token 影响

N 位常驻成员的站会每天增加 N 条参与者消息和一条主持人消息，每条几百个 token。评审会在两条消息中加入预读。

#### KV Cache 影响

每条消息追加到该仪式 `topicHint` 对应的常驻线程，之前的消息保持其缓存前缀。消息正文含当天日期，因此每天文本不同。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 本包渲染页面文本并告知常驻成员写入其中，但不创建或读取 Space 页面，因此站会内容和决策日志存放在常驻成员实际写入的位置。
- 目前没有任何包注册行动出口或预读提供者。在关键结果、信号和任务来源提供它们之前，条目无法登记，周会预读也只含暂缓决策。
- 作战室只在启动时投递一次，不安排周期性状态更新。
- 没有节假日日历。站会在日程内的每个工作日都会运行。
- 投递后、阶段写入前停止进程，可能导致重启后重复发送人类收件箱条目。常驻成员的投递使用 `dedupeKey`，职责准入会在冷却窗口内丢弃第二次。
- 同一毫秒内对同一仪式调用两次 `start` 会失败。

### 开发备注

<details>
<summary>维护者的工作上下文，点击展开</summary>

无。

</details>
