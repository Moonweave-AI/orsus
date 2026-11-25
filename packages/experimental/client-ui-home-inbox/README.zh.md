---
description: "显示成员的首页、收件箱和规划。首页读取任务、最新简报和常驻智能体状态。收件箱通过人类收件箱作出决定。规划把任务放到一天或一周上，并写入两个日期属性。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

[English](README.md) | 中文

## 概述

本包提供首页、收件箱和规划。每个页面都是一个 Web 主面板，各有侧边栏入口和 Host 控制器。首页汇总当前 Space 的近况和记录新任务。收件箱显示成员事项的依据和操作。规划在日历上安排任务和个人时间块。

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

在加载了 [`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 部分；缺少任一服务会在加载时失败。把本包作为 Web Client 插件启用，即可在侧边栏添加首页、收件箱和规划入口。浏览器插件先挂载生成的 `remote.home`、`remote.inbox` 和 `remote.planner` 方法，再注册页面；插件卸载时撤回这些方法。需要同时挂载 Host 控制器来处理请求。页面只在当前 Space 成员凭据有效时加载数据。访问权限变化时取消旧请求并清空页面状态。传输暂时中断时，已显示的本机所有者首页可继续只读查看。新连接建立或授权被拒绝时撤下原内容，后续页面使用重新验证的权限加载。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

每次浏览器调用都需要已验证的空间成员。`space-peer-auth` 的精确一元调用允许列表会从显式登录或本地 Host 的所有者绑定中提供成员身份。页面会提示其他调用方登录。

### 配置

所有字段都可选。首页字段位于 `home` 下。规划字段位于 `planner` 下。两个规划属性 ID 都为空时，任务安排写入已登录成员的日历。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dueWindowHours` | 24 | 在这么多小时内到期的任务以及已逾期的任务算作到期。 |
| `dueTaskLimit` | 20 | 最多列出的到期任务数。 |
| `awaitingLimit` | 10 | 最多列出的等待条目数；总数仍计入全部条目。 |
| `inboxScanLimit` | 500 | 每次扫描最多读取的收件箱条目数，按从新到旧顺序。更早的条目不会被考虑。 |
| `ledgerReadLimit` | 1000 | 七日活动趋势中，每个常驻智能体纳入的职责台账记录数上限。 |
| `budgetNearPercent` | 90 | 达到每日费用上限的该百分比时，常驻智能体显示接近预算的警告。 |
| `planner.blockStartPropertyId` | 空 | 保存时间块开始时刻的日期属性标识，值为 ISO-8601 时刻。 |
| `planner.blockEndPropertyId` | 空 | 保存时间块结束时刻的日期属性标识，值为 ISO-8601 时刻。 |

### 首页显示什么

首页显示日期、当前活动、待决定事项和今日安排。可用快速记录 Remote 时，提交标题会在当前 Space 的专用收集箱项目中保存任务，页面继续停留在首页。第一次记录时创建该项目，重试同一次提交会复用其请求标识。Command 或 Ctrl+J 聚焦记录框。启动时选到空会话会显示首页。恢复已有会话或已选择面板时，会保留该位置。启用规划、目标和信号时，首页显示对应日程、目标进度和信号概览。已挂载的命令面板可以打开 Space 问答。

首次使用清单读取当前空间的在用成员、挂载目录、项目、常驻智能体和任务。选择步骤可以打开对应的管理页面，或将焦点移到快速记录。收起状态按空间成员保存，可用「显示首次使用清单」恢复。

已有工作数据的 Space 会显示待决定事项、到期任务、活动智能体和新信号。图表使用当前可见决定、任务及信号的日期，以及 Host 记录的职责受理次数。结果不完整时，首页仍可显示已知的计数。

选择记录确认中的「打开任务」，可以直接打开所在 Space 的新任务。打开时会核对当前访问权限。

首次进入尚无在用项目或任务的 Space 时，首页会居中显示设置清单。环形进度显示已完成的步骤。选择第一项任务可打开快速记录，收起清单后会显示常规首页。

| 部分 | 来源与行为 |
|---|---|
| 到期任务 | 成员在其 Space 中、到期时间已逾期或位于到期窗口内的人类任务，按到期时间从早到晚排列。已完成、已取消或草稿状态的任务，以及分配给他人或智能体的任务，会被跳过。 |
| 等你决定 | 发给该成员的、类型为审批、草稿、编制申请或方案且仍为开放状态的收件箱条目，按从新到旧排列，显示类型、发布者名称和时间。页面显示还有多少条。 |
| 晨间简报 | 发给该成员的最新简报类型收件箱条目；条目仍为开放状态时带有未读标记。 |
| 智能体状态 | 成员所在 Space 中未归档、且成员可读取其人设页面的每个常驻智能体。一行显示姓名、角色、心跳和每日预算。 |

七日活动趋势统计当前成员可读取的常驻智能体的职责放行次数。有付款账户的常驻智能体还会计入模型台账记录的费用。视图为每个常驻智能体提供最近的线程活动与当日放行次数。Host 推导心跳状态：

| 状态 | 条件 |
|---|---|
| 运行中 | 该智能体的某个线程有正在运行的活动 Agent。 |
| 需要关注 | 该智能体的职责放行已暂停，今日记录的费用已达每日费用上限，或已达其 `budgetNearPercent`。页面显示原因。 |
| 空闲 | 其他情况。 |

预算条按今日记录的费用占章程每日费用上限的比例填充，达到上限时变为错误色。只有每日令牌上限的智能体以文字显示该上限，没有任何上限的智能体显示今日记录的费用。“今日”从 Host 所在时区的零点开始。

### 收件箱显示什么

收件箱按事项类型分组，选中事项后打开依据。审批排在编制申请、方案和草稿之前。分区为待你处理、全部未处理、稍后和已处理。在自主程度设置中开启通知后，当前成员收到需要决定的智能体请求时，应用内会弹出提示，可从中打开收件箱。订阅接收连接期间的新请求，连续到达时显示最新一条。关闭通知或切换当前成员会结束这次订阅。搜索按标题、发件人或正文筛选当前分区。多选开启行复选框。窄面板上的返回按钮回到队列。到了选择的提醒时间，暂存事项会回到通常的分区。唯一收件人可以重新打开自己标记完成且尚未过期的确认类事项。收件箱等待 8 秒后才向 Host 提交批准。在此期间可以点撤销或按 Z 取消。离开收件箱或失去成员权限会取消尚未提交的批准。Host 记录批准或拒绝后，决定即为最终结果。只有原始人类发件者仍在同一 Space 时，回复才会给对方发送一条新事项。回复中按 Enter 换行，按 Command 或 Ctrl+Enter 发送。滚动查看依据时，详情底部的决定操作仍可使用。编制面板提供对应会话时，可以在招聘申请的详情中打开审批会话。

事项行显示类型、发件人、标题、预览和时间。详情展示依据和可用操作。J 或 K 移动，A 批准，R 拒绝，E 标记完成，X 选择，H 稍后，Z 撤销受支持的操作。批量操作只发送给接受该操作的已选事项。在单条决定中输入的备注会写入审计行。

`list` 最多读取 `home.inboxScanLimit` 条事项，从新到旧，更早的事项被略去时页面会说明。侧边栏标记显示本次授权读取中的待处理数量。本端操作成功、收到新的智能体审批通知、延后时间到期或窗口重新获得焦点时，标记会刷新。`decide` 对每个标识调用一次 `ctx.humanInbox.decide`。该服务在事务开始时复核发起该决定的成员凭据，并在写入新状态的同一事务中写入审计行。本页不另存一份审计记录。某一条被拒绝时，批次继续。不存在或未发给当前成员的事项统一返回 `not-found`。空的、重复的或未知的决定会在调用收件箱之前被拒绝。

方向键、Home 与 End 可以移动队列焦点或切换分区。Command 或 Ctrl+A 选中筛选后的事项。Esc 清除选择，或从备注框回到页面焦点。列表超过 `longListThreshold` 后跳过屏幕外行的布局，仍保留键盘和无障碍访问。阈值默认为 100。Host 按 `home.inboxScanLimit` 限制扫描。

### 规划显示什么

桌面上的规划默认显示完整一周，窄屏默认显示日视图。通用设置可选择一周从周一或周日开始。日历侧边显示建议和待安排任务。关联任务在当前规划列表中且标题与建议不同时，建议卡会显示关联任务。工具栏切换日期范围并回到今天。日历底部可以切换周末和全天。可以把任务拖入日历，也可以选中任务后用键盘放置。用键盘选中任务后，焦点移到当前所选日期的首个时段。按 Escape 取消安排，焦点返回任务。移动和调整以 15 分钟为单位，未安排任务默认为一小时。现有时间块重叠时，可以把其中一项移到下一个空闲时段。同时配置两个日期属性时，任务时间以 ISO-8601 格式写入开始和结束属性。两项都留空时，任务时间保存为关联该任务的个人规划时间块。

成员可以在同一个日历中添加活动或专注时间块，编辑、按 15 分钟移动、调整时长或删除。编辑图标会在悬停或键盘聚焦时显示，在触屏上始终可见。触屏会加大每小时的高度，便于操作较短的时间块。发生重叠时，可以保留安排或移到下一个空闲时段。成员还可以接受或忽略已存储的提案。Host 持久保存时间块，并按空间和成员隔离。拥有原生空间工作集的智能体可调用 `planner_propose_block`，为工作集授权写入的任务建议时间块。提案会显示在该工作集授权者的规划页。

未安排列表包含分配给已登录成员的在用任务，以及该成员在 Space 的专用收集箱项目中创建的未分配任务。已完成、已取消、草稿及核验任务不会列出。两个属性都是时刻且结束晚于开始时，时间块按真实的开始和结束时间绘制，重叠时分栏。其他情况留在未安排列表。智能体泳道列出成员所在 Space 中、成员可以阅读其人设页面的每个常驻智能体。一行显示章程的每日费用和令牌上限、今日记录的费用、打开的工作线程数，以及职责插件在挂载并给出正整数时的 `maxConcurrentThreads`。

| 部分 | 来源与行为 |
|---|---|
| 时间块 | 两个属性 ID 都为空时使用成员的个人日历时间块，否则使用配置的开始和结束日期属性。移动保留时长，调整时长时更新结束时间。 |
| 未安排 | 尚未在个人日历安排、且没有有效配置日期的合资格任务。 |
| 智能体容量 | 章程的 `dailyCostLimitUsd` 和 `dailyTokenLimit`、Host 本地零点以来的职责台账费用、打开的工作线程，以及 `maxConcurrentThreads`。 |

任务的个人安排仅对当前有效的 Space 成员本人可见。并发安排使用陈旧日期时会被拒绝。只配置一个属性 ID、任一属性缺失或类型不符、或两个 ID 相同时，拖放在写入属性之前失败。注册表要求确认时会直接返回且不会存储。如果已配置属性的结束时间写入失败，开始时间可能已经写入。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 挂载 `home`、`inbox` 和 `planner` 远程控制器。三个控制器都从空间同伴适配器的 `ctx.verifiedSpaceMember` 读取已验证的成员。首页读取该成员可见的空间快照、收件箱和常驻智能体状态。规划在更新任务日期属性之前复核成员权限。首页清单的收起状态和规划日历记录共用一个存储域。存储域串行执行写入，每次变更记录前都会复核成员或智能体权限。浏览器调用失败时，相关页面会显示错误。

本包把 Host 和 Client 编译面分开。`src/home/types.ts` 中的传输类型没有值导入，两端共享；`src/home/controller.ts` 仅限 Host。包级文件（`src/index.ts`、`src/client/index.ts`、`package.json`、tsconfig 文件）由本包的每个页面共用；页面在自己的 `src/<page>*` 路径下添加文件，并在每个入口各加一次注册调用。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：配置与控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：页面注册 |
| [`src/home/controller.ts`](src/home/controller.ts) | 首页控制器及其配置 |
| [`src/home/types.ts`](src/home/types.ts) | 传输类型和 `home/unauthenticated` 错误码 |
| [`src/home/mount.ts`](src/home/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/home/port.ts`](src/home/port.ts) | `home` Remote 命名空间的类型化视图 |
| [`src/home/Home.tsx`](src/home/Home.tsx) | 页面组件 |
| [`src/home/model.ts`](src/home/model.ts) | 纯格式化、预算填充和失败消息 |
| [`src/home/locales.ts`](src/home/locales.ts) | 英文与中文文案 |
| [`src/inbox/controller.ts`](src/inbox/controller.ts) | 收件箱控制器：`list` 与 `decide` |
| [`src/inbox/types.ts`](src/inbox/types.ts) | 传输类型和收件箱错误码 |
| [`src/inbox/mount.ts`](src/inbox/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/inbox/port.ts`](src/inbox/port.ts) | `inbox` Remote 命名空间的类型化视图 |
| [`src/inbox/Inbox.tsx`](src/inbox/Inbox.tsx) | 页面组件 |
| [`src/inbox/sections.ts`](src/inbox/sections.ts) | 分区放置，以及一种类接受哪个决定 |
| [`src/inbox/model.ts`](src/inbox/model.ts) | 失败消息和头像字母 |
| [`src/inbox/locales.ts`](src/inbox/locales.ts) | 英文与中文文案 |
| [`src/planner/controller.ts`](src/planner/controller.ts) | 规划控制器：`getView` 与 `place` |
| [`src/planner/types.ts`](src/planner/types.ts) | 传输类型和规划错误码 |
| [`src/planner/schedule.ts`](src/planner/schedule.ts) | 时刻解析和本地周计算 |
| [`src/planner/mount.ts`](src/planner/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/planner/port.ts`](src/planner/port.ts) | `planner` Remote 命名空间的类型化视图 |
| [`src/planner/Planner.tsx`](src/planner/Planner.tsx) | 页面组件 |
| [`src/planner/model.ts`](src/planner/model.ts) | 标题、小时放置和失败消息 |
| [`src/planner/locales.ts`](src/planner/locales.ts) | 英文与中文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [人类收件箱](../human-inbox/README.zh.md) — 条目、类型和决定。
- [职责](../duty/README.zh.md) — 放行台账和暂停。
- [常驻智能体](../resident/README.zh.md) — 章程、预算和线程。
- [Space 对等体认证](../space-peer-auth/README.zh.md) — 已验证的成员身份。
- [实验性包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只有记录的费用** — 首页为有付款账户的常驻智能体显示记录的模型费用。规划页面读取职责台账，而放行记录通常省略费用。每日令牌上限以文字显示。
- **刷新** — 已显示的暂存到点时，收件箱会重新加载。Host 的其他变更在打开或刷新时显示。
- **没有例行事务和会议** — 例行事务随后续阶段加入，且目前没有会议来源。
- **扫描上限** — 比最新 `inboxScanLimit` 条更早的简报或等待条目不会被找到。常驻智能体的放行记录超过 `ledgerReadLimit` 时，首页会标记七日趋势的记录有省略。
- **Host 当天** — “今日”和到期窗口遵循 Host 的时钟和时区，而不是浏览器的。
- **决定记录** — 首页和收件箱通过收件箱控制器调用 `humanInbox.decide`，由该服务写入审计行。
- **稍后与回复。** 暂存仅适用于一位收件者，在到点、手动恢复或处理事项后结束。回复只会送达同一 Space 内仍有效的原始人类发件者。
- **收件箱扫描** — 收件箱最多读取 `home.inboxScanLimit` 条事项，从新到旧。更早的事项会被略去。
- **规划时区与刷新** — 日期按浏览器时区显示。手动刷新会重新加载任务安排及常驻智能体容量。
- **属性与容量** — 通过属性安排时间需要已有的日期属性。职责插件未挂载时，没有并发上限。令牌上限以文字显示。本页没有例行事务。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
