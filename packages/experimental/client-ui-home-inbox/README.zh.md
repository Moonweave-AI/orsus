---
description: "显示成员今天到期的任务、等待其决定的事项、最新简报，以及每个常驻智能体的心跳状态和每日预算；数据通过首页控制器读取自实时 Host 服务。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-home-inbox

[English](README.md) | 中文

## 概述

本包添加首页：一个带侧边栏入口的 Web 主面板，以及在 `home` Remote 命名空间下为其服务的 Host 控制器。首页是已登录 Space 成员的一列阅读页：已逾期和即将到期的任务与等待决定的收件箱条目共用一个列表，最新简报是正文，常驻智能体是带心跳状态和每日预算条的紧凑列表。页面只读取数据；对收件箱条目作出决定不属于首页。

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

在加载了 [`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 部分；缺少任一服务会在加载时失败。把本包作为 Web Client 插件启用，即可在侧边栏添加首页入口。浏览器部分等待 `remote.home`，因此在没有该控制器的 Host 上保持空闲。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-home-inbox'
  config:
    home:
      dueWindowHours: 24
```

每次调用都需要通过 `space-peer-auth` 登录的 Space 成员。Host 以 `home/unauthenticated` 拒绝其他调用方，页面提示成员先登录。`space-peer-auth` 已把 `home/getToday` 列入其精确一元允许列表，因此已登录成员的证明可以到达本控制器。

### 配置

所有字段可选，位于 `home` 下。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dueWindowHours` | 24 | 在这么多小时内到期的任务以及已逾期的任务算作到期。 |
| `dueTaskLimit` | 20 | 最多列出的到期任务数。 |
| `awaitingLimit` | 10 | 最多列出的等待条目数；总数仍计入全部条目。 |
| `inboxScanLimit` | 500 | 每次扫描最多读取的收件箱条目数，按从新到旧顺序。更早的条目不会被考虑。 |
| `ledgerReadLimit` | 1000 | 每个常驻智能体最多读取的职责台账记录数，用于今日计数和费用。 |
| `budgetNearPercent` | 90 | 达到每日费用上限的该百分比时，常驻智能体显示接近预算的警告。 |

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

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 为每个页面挂载一个控制器；首页控制器拥有 `home` 命名空间及其唯一方法 `getToday`。该方法从 Space 同伴适配器提供的 `ctx.verifiedSpaceMember` 读取已验证的成员，并从按该成员过滤的 Space 注册表快照、`ctx.humanInbox.list`、`ctx.residents`、职责台账、`ctx.duties.isPaused` 和活动 Agent 注册表组装视图。它不读取也不改变其他状态。浏览器部分渲染返回的视图，并把每个失败的调用映射为带重试按钮的本地化提示。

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
- **只读** — 首页不链接到任何决定或详情视图；决定通过人类收件箱作出。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
