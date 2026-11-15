---
description: "显示成员的首页、收件箱和规划。首页读取任务、最新简报和常驻智能体状态。收件箱通过人类收件箱作出决定。规划把任务放到一天或一周上，并写入两个日期属性。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

[English](README.md) | 中文

## 概述

本包添加首页、收件箱和规划。每一页都是带侧边栏入口的 Web 主面板，并各有一个 Host 控制器。首页在 `home` 下，是一列阅读页：到期任务和等待决定的事项、最新简报，以及常驻智能体预算。收件箱在 `inbox` 下，负责对条目作出决定。规划在 `planner` 下，显示一天或一周；把任务拖到某一小时会把这一小时写成两个日期属性。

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

在加载了 [`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 部分；缺少任一服务会在加载时失败。把本包作为 Web Client 插件启用，即可在侧边栏添加首页、收件箱和规划入口。浏览器插件先挂载生成的 `remote.home`、`remote.inbox` 和 `remote.planner` 方法，再注册页面；插件卸载时撤回这些方法。需要同时挂载 Host 控制器来处理请求。页面只在当前 Space 成员凭据有效时加载数据。成员访问权限变更会清空页面缓存并取消旧请求。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

每次调用都需要通过 `space-peer-auth` 登录的 Space 成员。Host 拒绝其他调用方，页面提示成员先登录。`space-peer-auth` 已把 `home/getToday`、`inbox/list`、`inbox/decide`、`planner/getView` 和 `planner/place` 列入其精确一元允许列表，因此已登录成员的证明可以到达首页、收件箱和规划控制器。

### 配置

所有字段都可选。首页字段位于 `home` 下。规划字段位于 `planner` 下。属性标识为空是合法配置，拖放会失败。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dueWindowHours` | 24 | 在这么多小时内到期的任务以及已逾期的任务算作到期。 |
| `dueTaskLimit` | 20 | 最多列出的到期任务数。 |
| `awaitingLimit` | 10 | 最多列出的等待条目数；总数仍计入全部条目。 |
| `inboxScanLimit` | 500 | 每次扫描最多读取的收件箱条目数，按从新到旧顺序。更早的条目不会被考虑。 |
| `ledgerReadLimit` | 1000 | 每个常驻智能体最多读取的职责台账记录数，用于今日计数和费用。 |
| `budgetNearPercent` | 90 | 达到每日费用上限的该百分比时，常驻智能体显示接近预算的警告。 |
| `planner.blockStartPropertyId` | 空 | 保存时间块开始时刻的日期属性标识，值为 ISO-8601 时刻。 |
| `planner.blockEndPropertyId` | 空 | 保存时间块结束时刻的日期属性标识，值为 ISO-8601 时刻。 |

### 首页显示什么

页面位于 Space 外壳内，不另加一层应用标题。标题是日历上的这一天。到期任务排在同一列表的前面，后面是等待决定的条目；每一行有安静的类型和时间，逾期时间使用错误色。简报是一块正文，仍处于开放状态时带一个圆点。常驻智能体是一行姓名、角色、心跳和预算条。

| 部分 | 来源与行为 |
|---|---|
| 到期任务 | 成员在其 Space 中、到期时间已逾期或位于到期窗口内的人类任务，按到期时间从早到晚排列。已完成、已取消或草稿状态的任务，以及分配给他人或智能体的任务，会被跳过。 |
| 等你决定 | 发给该成员的、类型为审批、草稿、编制申请或方案且仍为开放状态的收件箱条目，按从新到旧排列，显示类型、发布者名称和时间。页面显示还有多少条。 |
| 晨间简报 | 发给该成员的最新简报类型收件箱条目；条目仍为开放状态时带有未读标记。 |
| 智能体状态 | 成员所在 Space 中未归档、且成员可读取其人设页面的每个常驻智能体。一行显示姓名、角色、心跳和每日预算。 |

视图还带有生命周期、最近的线程活动和今日已放行的触发次数；页面不把它们印成单独的数字。心跳状态由 Host 推导：

| 状态 | 条件 |
|---|---|
| 运行中 | 该智能体的某个线程有正在运行的活动 Agent。 |
| 需要关注 | 该智能体的职责放行已暂停，今日记录的费用已达每日费用上限，或已达其 `budgetNearPercent`。页面显示原因。 |
| 空闲 | 其他情况。 |

预算条按今日记录的费用占章程每日费用上限的比例填充，达到上限时变为错误色。只有每日令牌上限的智能体以文字显示该上限，没有任何上限的智能体显示今日记录的费用。“今日”从 Host 所在时区的零点开始。

### 收件箱显示什么

收件箱与首页同一栏宽，是一列阅读页，不是卡片网格。四个分区是重要（Important）、其他（Other）、稍后（Later）和已清除（Cleared）。每条扫描到的事项只进入一个分区。重要是种类为审批、草稿、编制申请或方案的未处理事项，但其存储分区为 `later` 的除外。其他是其余未处理事项。稍后是存储分区恰好为 `later` 的未处理事项。已清除是状态不是 `open` 的全部事项，包括已批准、已拒绝、已完成和已过期。人类收件箱把 `section` 存成自由字符串，没有修改它的方法，也没有推迟方法，因此页面不提供会写入稍后的控件。

一行包含复选框、头像、标题、最多两行的正文和时间。焦点事项在列表下方同一列中打开：正文、记录了触发、分诊、事实和差异时的依据面板，以及该种类接受的操作。未处理的审批、草稿、编制申请和方案提供批准和拒绝。其他未处理种类提供完成。已清除的事项不提供操作。`j` 和 `k` 移动焦点，`a` 批准，`r` 拒绝，`e` 标为完成。每个键只作用于焦点事项，并且仅当该事项接受这个决定时才生效。勾选的行会启用批准所选、拒绝所选和完成所选，且只发给接受该决定的已勾选行。批量按钮不发送备注。焦点事项上写下的备注会传给 `decide`，并记在该事项的审计行上。

`list` 最多读取 `home.inboxScanLimit` 条事项，从新到旧，更早的事项被略去时页面会说明。`decide` 对每个标识调用一次 `ctx.humanInbox.decide`。该服务在事务开始时复核发起该决定的成员凭据，并在写入新状态的同一事务中写入审计行。本页不另存一份审计记录。某一条被拒绝时，批次继续。不存在或未发给当前成员的事项统一返回 `not-found`。空的、重复的或未知的决定会在调用收件箱之前被拒绝。

列表是 roving tabindex 组合控件：只有一行及其复选框是 Tab 停靠点，上、下、Home 和 End 同时移动焦点行与键盘焦点。分区标签用左、右、Home 和 End 切换，只有一个 Tab 停靠点。Esc 清除已勾选的行，在备注框中按 Esc 会把焦点交还页面。焦点环使用 `:focus-visible`。长标题会换行，并以 `title` 保留完整文本。宽度低于 520px 时，栏边距降为 20px，所有分组换行，375px 下页面没有横向滚动。行数超过 `longListThreshold`（`Inbox` 的正整数属性，默认 100，其他值抛出 `InboxConfigError`）时，行设置 `content-visibility: auto`，浏览器跳过屏幕外行的布局，而这些行仍可获得焦点并保留在无障碍树中。收件箱的行高不固定，因此用它取代脚本窗口化。Host 已用 `home.inboxScanLimit` 限定列表长度。这些行为未做真实浏览器验证；jsdom 测试覆盖角色、标签和按键。 规划页不用拖拽也能放置任务：任务上的「移动」选中它，之后每个小时时段都提供「放在这里」按钮，Esc 取消。首页和规划页的行显示 `:focus-visible` 焦点环。

### 规划显示什么

规划与首页同一栏宽。标题在日视图是这一天，在周视图是周一到周日。未安排的任务在一个列表里。日程在日视图是一列小时，在周视图是七列。周视图在这一列内部横向滚动。把任务放到某一小时，会通过 Space 注册表的授权属性写入方法保存这一小时的开始和结束。文本是规范的 ISO-8601 时刻。两个属性标识来自 `planner.blockStartPropertyId` 和 `planner.blockEndPropertyId`。本页不创建属性定义，也不修改 `dueAt`。

任务属于已登录成员、仍在进行、并且不是已完成、已取消、草稿或核验任务时才会列出。两个属性都是时刻且结束晚于开始时，任务画在开始所在的那一小时。其他情况留在未安排列表。智能体泳道列出成员所在 Space 中、成员可以阅读其人设页面的每个常驻智能体。一行显示章程的每日费用和令牌上限、今日记录的费用、打开的工作线程数，以及职责插件在挂载并给出正整数时的 `maxConcurrentThreads`。

| 部分 | 来源与行为 |
|---|---|
| 时间块 | 配置中指名的开始和结束日期属性。拖放写入被放下的那一小时，以及一小时后的时刻。 |
| 未安排 | 两个属性不是一对向前的时刻的任务。 |
| 智能体容量 | 章程的 `dailyCostLimitUsd` 和 `dailyTokenLimit`、Host 本地零点以来的职责台账费用、打开的工作线程，以及 `maxConcurrentThreads`。 |

配置的标识为空、任务上不存在，或类型不是 `date` 时，拖放在任何写入之前失败，页面显示 Space 的错误。开始和结束使用同一个标识时，在写入之前被拒绝，页面说明这个时间块无法保存。注册表要求确认时不会存储，页面会说明。注册表的拒绝，包括页面上显示的值已经过期，会显示该错误的消息。结束写入失败时，开始可能已经写入。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 为每个页面挂载一个控制器。首页控制器拥有 `home` 命名空间和 `getToday`。收件箱控制器拥有 `inbox` 命名空间以及 `list` 和 `decide`。规划控制器拥有 `planner` 命名空间以及 `getView` 和 `place`。三者都从 Space 同伴适配器提供的 `ctx.verifiedSpaceMember` 读取已验证的成员。`getToday` 从按该成员过滤的 Space 注册表快照、`ctx.humanInbox.list`、`ctx.residents`、职责台账、`ctx.duties.isPaused` 和活动 Agent 注册表组装视图，并且不改变状态。`decide` 对每个标识调用 `ctx.humanInbox.decide`；该服务追加审计行。`place` 先写开始，再写结束。每次属性写入获准前都复核成员凭据、任务归属和日期属性。首页和规划在读取职责台账后复核人设页面权限。规划随后读取当前任务快照。浏览器部分渲染返回的视图，并把每个失败的调用映射为带重试按钮的本地化提示。Space 的拒绝会带上该错误的消息。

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

- **只有记录的费用** — 职责台账有费用字段，但放行流程尚未写入，因此在出现费用来源之前，今日费用显示为零。没有记录每日令牌用量，所以令牌上限没有预算条。
- **没有实时更新** — 页面在打开和点击刷新时加载；不会跟随收件箱或常驻智能体的变化。
- **没有例行事务和会议** — 例行事务随后续阶段加入，且目前没有会议来源。
- **扫描上限** — 比最新 `inboxScanLimit` 条更早的简报或等待条目不会被找到，今日台账记录超过 `ledgerReadLimit` 的常驻智能体会少计。
- **Host 当天** — “今日”和到期窗口遵循 Host 的时钟和时区，而不是浏览器的。
- **首页不作出决定** — 首页不链接到决定视图。收件箱通过调用 `humanInbox.decide` 处理事项，并由该服务写入审计行。
- **不能移到稍后** — 收件箱把 `section` 存成自由字符串，没有修改它的方法，也没有推迟方法。稍后只列出已经以 `later` 存储且仍未处理的事项。
- **收件箱扫描** — 收件箱最多读取 `home.inboxScanLimit` 条事项，从新到旧。更早的事项会被略去。
- **一小时的时间块** — 拖放保存被放下的那一小时，以及一小时后的时刻。更长的时间块会变成一小时。一周从浏览器时区的周一开始。在刷新之前，网格不会跟随收件箱或常驻智能体的变化。
- **属性标识** — 本页不创建日期属性。标识为空、属性不存在，或属性类型不是 `date` 时，这一次拖放失败。职责插件未挂载时，没有并发上限。没有记录令牌用量，所以令牌上限没有预算条。本页没有例行事务。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
