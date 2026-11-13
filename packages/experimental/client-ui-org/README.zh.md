---
description: "按圈子显示成员、角色、心跳和自主权，并从成员行打开常驻智能体档案。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

[English](README.md) | 中文

## 概述

本包加入组织图页面。它是带侧栏入口的 Web 主面板，Host 控制器位于 `orgChart`。页面把圈子列成两行，把所选圈子显示为一块含成员、角色、心跳和自主权的填充底，并在点击常驻智能体成员时打开其档案。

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

在挂载了 [`org`](../org/README.zh.md)、[`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 半部；缺少服务会在加载时失败。把本包作为 Web Client 插件启用后，侧栏会出现「组织图」。浏览器半部等待 `remote.orgChart`，因此在控制器挂载之前页面保持闲置。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
```

每次调用都需要通过 `space-peer-auth` 登录的空间成员。Host 拒绝其他调用者，页面会提示成员先登录。已登录成员的证明只有在 `orgChart/getChart` 列入该包的精确一元允许列表时才会到达控制器。

### 配置

所有字段可选，位于 `orgChart` 下。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ledgerReadLimit` | 1000 | 每个常驻智能体为今日费用读取的职责台账条数上限。 |
| `budgetNearPercent` | 90 | 今日费用达到每日费用上限的该百分比时，显示将超支。 |

### 页面显示内容

页面位于空间壳层中，不另加一层应用页头。标题是「组织图」。圈子是一组两行列表。所选圈子是唯一的填充底：使命、领域、角色、心跳、自主权和成员。常驻智能体成员行是打开 [`resident.profile`](../client-ui-resident/README.zh.md) 的控件。人类成员不是控件。

| 部分 | 来源与行为 |
|---|---|
| 圈子 | `ctx.org` 中的每个圈子，按注册表插入顺序。上级圈子存在时显示其名称。 |
| 角色 | 所选圈子的角色。空岗仍留在角色列表中，没有成员行。 |
| 成员 | 在岗任命。人类名称在空间 principal 有显示名时使用该名。常驻智能体仅在成员可读取其人格页、未被归档、且属于该成员所在空间时列出。 |
| 心跳 | 某个线程有正在运行的 Agent 时为运行中。职责准入已暂停，或今日已记录费用达到、或达到 `budgetNearPercent` 的每日费用上限时为需要关注。其余为空闲。圈子取其可见常驻成员中最严重的一档。 |
| 自主权 | 章程各操作类别中的最高级别。圈子取可见常驻成员中的最高值。 |
| 档案 | 点击常驻智能体即用该 id 打开 `resident.profile`。返回回到组织图。没有常驻档案插件时，页面显示档案不可用。 |

「今天」从 Host 时区的午夜开始。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 入口 `apply` 把 `OrgChartController` 挂到 `orgChart` 命名空间。`getChart` 从 `ctx.verifiedSpaceMember` 读取已核验成员，再从 `ctx.org` 组装圈子，从空间注册表取名称，从职责台账、`ctx.duties.isPaused` 和现场 Agent 注册表推导心跳，并从各常驻智能体章程读取自主权。它不改变任何状态。浏览器半部渲染返回的视图，并把每次失败的调用映射为带「重试」按钮的本地化提示。

本包把 Host 与 Client 编译面分开。`src/chart/types.ts` 中的线上类型没有值导入，双方共用；`src/chart/controller.ts` 仅 Host 使用。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 入口：配置和控制器挂载 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器入口：页面注册 |
| [`src/chart/controller.ts`](src/chart/controller.ts) | 组织图控制器及其配置 |
| [`src/chart/types.ts`](src/chart/types.ts) | 线上类型和 `org-chart/unauthenticated` 错误码 |
| [`src/chart/status.ts`](src/chart/status.ts) | 心跳排序和自主权峰值 |
| [`src/chart/mount.ts`](src/chart/mount.ts) | 文案、主面板和侧栏注册 |
| [`src/chart/port.ts`](src/chart/port.ts) | `orgChart` Remote 命名空间的类型视图 |
| [`src/chart/OrgChart.tsx`](src/chart/OrgChart.tsx) | 页面组件 |
| [`src/chart/model.ts`](src/chart/model.ts) | 短时间和失败消息 |
| [`src/chart/locales.ts`](src/chart/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [组织注册表](../org/README.zh.md) — 圈子、角色和任命。
- [常驻智能体档案](../client-ui-resident/README.zh.md) — 从成员行打开的档案页。
- [职责](../duty/README.zh.md) — 准入台账和暂停。
- [空间 Peer 认证](../space-peer-auth/README.zh.md) — 已核验的成员身份。
- [实验包](../README.zh.md) — 孵化状态和发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **无实时更新** — 页面在打开和刷新时加载，不跟踪组织或常驻智能体的后续变化。
- **仅已记录费用** — 职责台账有费用字段，但准入尚未写入，因此在有费用来源之前今日费用读为零。
- **扫描上限** — 今日台账超过 `ledgerReadLimit` 条的常驻智能体可能漏计会触发警告的费用。
- **Host 日** — 「今天」跟随 Host 时钟及其时区，不跟随浏览器。
- **人类成员** — 人类行没有心跳、自主权或档案。打开档案需要常驻档案插件。
- **人员编制界面** — 编制申请、试用、记分卡和离岗向导将在后续阶段加入本包。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
