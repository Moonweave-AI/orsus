---
description: "显示成员的首页和规划。首页读取任务、最新简报和常驻智能体状态。规划把任务放到一天或一周上，并写入两个日期属性。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

[English](README.md) | 中文

## 概述

本包提供首页和可嵌入的日历。首页是带侧边栏入口和 Host 控制器的 Web 主面板。首页显示此刻需要成员处理的事项和今天的安排，并可记录新任务。日历在“项目与任务”中以月、周、日视图显示截止日期、项目里程碑、任务和个人时间块。任务和里程碑在外壳侧边预览中打开，每个页面都会注册自己的顶部路径。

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

在加载了 [`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 部分；缺少任一服务会在加载时失败。把本包作为 Web Client 插件启用，即可在侧边栏添加首页和规划入口。浏览器插件先挂载生成的 `remote.home` 和 `remote.planner` 方法，再注册页面；插件卸载时撤回这些方法。需要同时挂载 Host 控制器来处理请求。页面只在当前 Space 成员凭据有效时加载数据。访问权限变化时取消旧请求并清空页面状态。传输暂时中断时，已显示的本机所有者首页可继续只读查看。新连接建立或授权被拒绝时撤下原内容，后续页面使用重新验证的权限加载。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueTaskLimit: 20
    planner:
      blockStartPropertyId: prop_start
      blockEndPropertyId: prop_end
```

每次浏览器调用都需要已验证的空间成员。`space-peer-auth` 的精确一元调用允许列表会从显式登录或本地 Host 的所有者绑定中提供成员身份。页面会提示其他调用方登录。

### 配置

所有字段都可选。首页字段位于 `home` 下。规划字段位于 `planner` 下。两个规划属性 ID 都为空时，任务安排写入已登录成员的日历。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dueTaskLimit` | 20 | 首页为「今天」和「之后」最多读取的未完成任务数。 |
| `awaitingLimit` | 10 | 「等你处理」最多列出的请求数；计数仍包含全部请求。 |
| `inboxScanLimit` | 500 | 收件箱留给待决定事项之外各行的名额，也是首页最多扫描的收件箱条目数。待决定事项永远不会被截掉。 |
| `ledgerReadLimit` | 1000 | 七日活动趋势中，每个常驻智能体纳入的职责台账记录数上限。 |
| `urgentWithinMinutes` | 60 | 在这么多分钟内到期的新智能体请求，横幅视为紧急。 |
| `planner.blockStartPropertyId` | 空 | 保存时间块开始时刻的日期属性标识，值为 ISO-8601 时刻。 |
| `planner.blockEndPropertyId` | 空 | 保存时间块结束时刻的日期属性标识，值为 ISO-8601 时刻。 |

### 首页显示什么

首页读取每位成员一个由 `HomeDomain` 提供的 `home` 工作区实体。页面显示问候语、日期、需要成员处理的请求数和运行中的任务数、单行记录输入框、「等你处理」和「今天」。侧边栏「开始使用」胶囊读取同一实体。

「等你处理」列出成员名下未处理且不是纯通知的收件箱请求，按时间倒序，最多 `home.awaitingLimit` 条。每行显示请求人、类型与时间，以及高于低的风险标签。非审批请求带「稍后提醒我」按钮，将其暂停六小时；撤销会唤醒它。链接可打开完整收件箱，「需要你」计数包含所有未处理请求，已暂停的也算在内。提及和指派通知仍留在收件箱。

「今天」列出成员当天的日历时间块，以及已逾期、今天到期或由智能体运行的任务，并显示「运行中」标记和负责人。折叠的「之后」列出今天之后到期的未完成任务。两者读取 Space 任务和规划器时间块；首页不写入它们。

快速记录会创建任务，可选项目、负责人（本人、其他成员或智能体）和截止日期：今天、明天、下周一或无。遇到同名的未完成任务时会警告一次。记录确认在任务未变更时提供撤销：仅当页面修订号仍与记录返回的一致时，Host 才将其移入回收站。

「你离开期间」列出成员上次访问之后完成或失败的运行，上次访问读取自成员偏好的 `home` 字段；「标记为已读」会保存访问时间。「自定义首页」按成员重新排序或隐藏「等你处理」、「今天」和「你离开期间」。隐藏不会删除任何内容，每次布局更改都提供撤销。

「开始使用」胶囊列出尚未完成的步骤：智能体、任务、邀请、项目和文件夹，均读取自 Space。有目的地的步骤可直接打开。关闭状态按 Space 成员保存。首页每 20 秒刷新一次，并在收件箱通知变更时刷新，因为任务、时间块和运行的变更发生在工作区领域之外。

### 首页的决定去向

首页列出工作区 `inbox` 类型中未处理的 `approval`、`draft`、`requisition` 和 `proposal` 事项，并通过 `workspaceDecider` 处理：向工作区存储发送 `allowRequest`（范围 `once`）或 `denyRequest`。收件箱页面、角标和通知属于 [`client-ui-comms`](../client-ui-comms/README.zh.md)；本包不再保留收件箱页面、控制器或 `inbox` Remote。

### 日历显示什么

日历提供月、周、日三种视图，没有侧边栏入口。“项目与任务”页面通过 `ctx.uiPlannerCalendar` 渲染它；该组件接受 `initialMode`（`month`、`week` 或 `day`），不绘制页面标题、边距和页面滚动，标题和高度由宿主页面提供。它在当前 Space 访问权限下加载数据，跟随产品语言和每周起始日设置，并在侧边预览中打开任务和里程碑。`Planner` 组件及其 `embedded`、`initialMode` 属性也从 `./client` 入口导出。桌面默认显示周视图，窄屏默认显示日视图。三种视图都显示时间块、任务到期日和项目里程碑。项目计划不保存里程碑到期日，因此已验收的里程碑显示在验收日期，未验收的显示在其关联任务中最晚的到期日；两者都没有的里程碑不显示。按日期选择的到期时间以 UTC 零点保存，在任何时区都显示为该日期。月视图的每个格子列出三项，其余链接到日视图。任务和里程碑在侧边预览中打开，时间块编辑器链接到其任务。通用设置可选择一周从周一或周日开始。日历侧边显示建议和待安排任务。关联任务在当前规划列表中且标题与建议不同时，建议卡会显示关联任务。工具栏切换日期范围并回到今天。日历底部可以切换全天显示。可以把任务拖入日历，也可以选中任务后用键盘放置。用键盘选中任务后，焦点移到当前所选日期的首个时段。按 Escape 取消安排，焦点返回任务。移动和调整以 15 分钟为单位，未安排任务默认为一小时。在月视图中，拖放或方向键只改变日期（上下键移动一周），未安排任务占用从 09:00 起第一个空闲的工作时段。移动会立即显示。写入未正常完成时，页面先重新加载，再说明实际保存的内容：原时间、所请求的时间、其他结果（例如只保存了新的开始时间），或无法确认。上下键每次移动实际经过的 15 分钟，跨夏令时切换时也是如此。现有时间块重叠时，可以把其中一项移到下一个空闲时段。同时配置两个日期属性时，任务时间以 ISO-8601 格式写入开始和结束属性。两项都留空时，任务时间保存为关联该任务的个人规划时间块。两项都留空时，标准“开始”属性为早于截止日期的时刻的任务，也会从该开始时间画到截止日期，标准“预估”以点数显示在托盘标题旁；预估从不被当作时间读取。

成员可以在同一个日历中添加活动或专注时间块，编辑、按 15 分钟移动、调整时长或删除。编辑图标会在悬停或键盘聚焦时显示，在触屏上始终可见。触屏会加大每小时的高度，便于操作较短的时间块。发生重叠时，可以保留安排或移到下一个空闲时段。成员还可以接受或忽略已存储的提案。Host 持久保存时间块，并按空间和成员隔离。每个已存时间块带有修订号，`updateBlock` 要求提供调用方读取到的修订号。若时间块之后发生过变化，则不写入任何内容，`planner/block-conflict` 返回已存时间块：编辑器保留已输入的字段，可选择保存这些字段或改用最新值；移动或调整时长则提示未保存。拥有原生空间工作集的智能体可调用 `planner_propose_block`，为工作集授权写入的任务建议时间块。提案会显示在该工作集授权者的规划页。

未安排列表包含分配给已登录成员的在用任务，以及该成员在 Space 的专用收集箱项目中创建的未分配任务。草稿与其他在用任务一样列出。已完成、已取消及核验任务不会列出。日历显示成员可读的所有带到期时间的任务，包括草稿；已取消和核验任务除外。两个属性都是时刻且结束晚于开始时，时间块按真实的开始和结束时间绘制，重叠时分栏。该列表标题为“待安排”。任务一旦有了时间块或到期日就会离开：到期日落在当前日或周内的任务列在“到期”分组下，未留出时间，仍可再安排时间块；没有日期的任务留在“未安排”下。月视图只列“未安排”。其他情况留在未安排列表。智能体泳道列出成员所在 Space 中、成员可以阅读其人设页面的每个常驻智能体。一行显示章程的每日费用和令牌上限、今日记录的费用、打开的工作线程数，以及职责插件在挂载并给出正整数时的 `maxConcurrentThreads`。

| 部分 | 来源与行为 |
|---|---|
| 时间块 | 两个属性 ID 都为空时使用成员的个人日历时间块，否则使用配置的开始和结束日期属性。移动保留时长，调整时长时更新结束时间。 |
| 未安排 | 尚未在个人日历安排、没有有效配置日期且没有到期日的合资格任务。 |
| 智能体容量 | 章程的 `dailyCostLimitUsd` 和 `dailyTokenLimit`、Host 本地零点以来的职责台账费用、打开的工作线程，以及 `maxConcurrentThreads`。 |

任务的个人安排仅对当前有效的 Space 成员本人可见。并发安排使用陈旧日期时会被拒绝。只配置一个属性 ID、任一属性缺失或类型不符、或两个 ID 相同时，拖放在写入属性之前失败。注册表要求确认时会直接返回且不会存储。如果已配置属性的结束时间写入失败，开始时间可能已经写入。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 挂载提供 `home` 工作区实体的 `HomeDomain` 和 `planner` 远程控制器。规划从空间同伴适配器的 `ctx.verifiedSpaceMember` 读取已验证的成员，并在更新任务日期属性之前复核成员权限。首页通过只读适配器读取该成员可见的空间快照、收件箱、规划器时间块和运行。首页清单的收起状态和规划日历记录共用一个存储域。存储域串行执行写入，每次变更记录前都会复核成员或智能体权限。浏览器调用失败时，相关页面会显示错误。

本包把 Host 和 Client 编译面分开。`src/home/types.ts` 中的传输类型没有值导入，两端共享；`src/home/config.ts`、`src/home/domain.ts` 和 `src/home/entity.ts` 属于 Host 侧，其中 `entity.ts` 可在浏览器中使用。包级文件（`src/index.ts`、`src/client/index.ts`、`package.json`、tsconfig 文件）由本包的每个页面共用；页面在自己的 `src/<page>*` 路径下添加文件，并在每个入口各加一次注册调用。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：配置与控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：页面注册 |
| [`src/home/domain.ts`](src/home/domain.ts) | `home` 工作区实体及其动作 |
| [`src/home/config.ts`](src/home/config.ts) | 首页可调参数 |
| [`src/home/entity.ts`](src/home/entity.ts) | 可在浏览器中使用的 `home` 实体和动作输入 |
| [`src/home/types.ts`](src/home/types.ts) | 记录命令类型和 Remote 错误码 |
| [`src/home/mount.ts`](src/home/mount.ts) | 词典、主面板和侧边栏注册 |
| [`src/home/outcome.ts`](src/home/outcome.ts) | 存储结果和缓存视图的页面读取形式 |
| [`src/home/Home.tsx`](src/home/Home.tsx) | 页面组件，含 `Capture`、`Rows` 和 `CustomizeHome` |
| [`src/home/OnboardingPill.tsx`](src/home/OnboardingPill.tsx) | 侧边栏「开始使用」胶囊 |
| [`src/home/model.ts`](src/home/model.ts) | 问候语、相对时间和截止时刻 |
| [`src/home/locales.ts`](src/home/locales.ts) | 英文与中文文案 |
| [`src/client/paths.ts`](src/client/paths.ts) | 顶部路径和侧边预览类型 |
| [`src/planner/outcome.ts`](src/planner/outcome.ts) | 写入中断后重新加载所显示的结果 |
| [`src/planner/MonthGrid.tsx`](src/planner/MonthGrid.tsx) | 月视图 |
| [`src/planner/PlannerPeek.tsx`](src/planner/PlannerPeek.tsx) | 任务与里程碑的侧边预览 |
| [`src/inbox/types.ts`](src/inbox/types.ts) | 传输类型和收件箱错误码 |
| [`src/inbox/port.ts`](src/inbox/port.ts) | 首页决定端口，由 `workspaceDecider` 实现 |
| [`src/inbox/sections.ts`](src/inbox/sections.ts) | 分区放置，以及一种类接受哪个决定 |
| [`src/inbox/model.ts`](src/inbox/model.ts) | 权限拒绝的词典键 |
| [`src/planner/controller.ts`](src/planner/controller.ts) | 规划控制器：`getView`、`getTask` 与 `place` |
| [`src/planner/types.ts`](src/planner/types.ts) | 传输类型和规划错误码 |
| [`src/planner/schedule.ts`](src/planner/schedule.ts) | 时刻解析和本地周计算 |
| [`src/planner/mount.ts`](src/planner/mount.ts) | 词典、侧边预览和 `uiPlannerCalendar` 组件 |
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

- **只有记录的费用** — 日历的容量读取职责台账，而放行记录通常省略费用。每日令牌上限以文字显示。
- **不显示会议** — 目前没有会议来源。
- **扫描上限** — 比最新 `inboxScanLimit` 条更早的简报不会被找到。首页每次加载都读取全部未处理事项。
- **Host 当天** — 日历的预算遵循 Host 的日期。到期任务和日历日期遵循浏览器的日期。
- **决定记录** — 首页通过工作区存储作出决定，由工作区日志记录。
- **稍后与回复。** 暂存仅适用于一位收件者，在到点、手动恢复或处理事项后结束。回复只会送达同一 Space 内仍有效的原始人类发件者。
- **待提交的批准与草稿** — 两者都只保存在浏览器页面中。无视提醒关闭页面或退出桌面应用会丢弃未提交的批准，且不做任何决定；卸载插件时会记录丢弃数量。
- **里程碑日期与通知** — 里程碑日期按上文规则推导。Space 通知不记录发起人，不指明操作者的分配写入，也会通知把任务分配给自己的成员。
- **规划时区与刷新** — 日期按浏览器时区显示。手动刷新会重新加载任务安排及常驻智能体容量。
- **属性与容量** — 通过属性安排时间需要已有的日期属性。职责插件未挂载时，没有并发上限。令牌上限以文字显示。本页没有例行事务。
- **延期的 v7 项** — 自动化运行重试、超出扫描上限的服务端搜索、日历上派生的智能体运行项、首页的计划运行、来自服务端数据的离开摘要和服务端推导的引导步骤尚未实现。警报列出本主机能执行的计划重试和重新登录提示。重试只运行会话属于该成员所在空间的计划，或该成员为所有者时的普通会话的计划。经 RPC 设置的提醒必须以已登录成员为 `from`，收件人须为空间成员。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
