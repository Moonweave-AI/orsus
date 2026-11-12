---
description: "通过注册在插槽中的各视图类型渲染器显示空间已保存视图，自行绘制列表、看板和活动视图，没有插件渲染的类型显示安装提示。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

[English](README.md) | 中文

## 概述

本包占用空间数据库页面的 `space.database.view` 插槽，并声明按键插槽 `space.view`。渲染器按视图类型注册。只要某类型注册了渲染器，数据库页面就把视图交给插槽；其他未注册类型显示指向插件页面的安装提示。本包自行渲染 `list` 类型（按属性分组、行内状态修改）与 `board` 看板类型（按状态或选择属性分列、可选泳道、WIP 限制、卡片拖拽换列，以及拖拽分配常驻 agent 需确认不自动执行）。`activity` 类型显示当前查看者可读的 Space 活动。本包还导出成员选择器与头像组件。其他渲染器由后续包加入。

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

将本包作为 Web 客户端插件启用；其 Host 导出不做任何事，包也没有配置字段。哪些类型可以保存由空间账本决定，见[已保存视图类型](../../workspace/space/README.zh.md#saved-view-kinds)。

### 注册渲染器

插件通过 `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)` 渲染一种类型。组件会收到当前视图（含 `kind` 及其带类型的 `config`）、数据库的属性定义、按树顺序排列的活动行及其活动后代、仅属于这些行的已存储单元格值，以及 `onOpen` 回调。组件根据 `config` 自行筛选和分组行，并忽略不匹配任何定义的属性引用，因为移除属性不会修改已存储的 `config`。页面在渲染器上方只绘制视图标签页，因此渲染器自行绘制工具栏。键就是已存储的类型，因此 Host 插件通过空间视图类型注册表注册的类型，也以同样方式渲染。

### 成员选择器

Client 入口导出 `MemberPicker` 和 `MemberAvatar`。选择器接收可选的人类和常驻 agent（`{ ref: SpaceMemberRef, name }` 选项）、当前的 `SpaceMemberRef[]`、`multiple` 与 `onChange`，在同一个可搜索的 `listbox` 中列出两类成员。人类使用圆形头像，agent 使用圆角方形头像；两类成员的选择与输出值走同一条路径。选择器不写入属性，由调用方用 `@moonweaveai/dsh-space/types` 的 `formatMemberValue` 序列化。

### 列表视图

`list` 渲染器以键 `list` 和 `space-list` 词典注册。它的各行就是数据库的行，即表格视图显示的那些行，按视图的 `config.filter`（视图没有 `config` 时用扁平筛选字段）筛选，并按扁平排序字段排序。只渲染视口附近的行，行高固定为 40 px，因此滚动开销随视口而不是行数变化。

| 部分 | 行为 |
|---|---|
| 分组 | 起始值为 `config.groupBy`（没有 `config` 时为扁平分组字段），可在工具栏改为页面状态、负责人或任一属性。引用已移除属性时不分组。分组是一个可折叠其行的按钮；空值归入“无值”分组。 |
| 子任务 | 有后代的行带展开按钮。`config.expandSubtasks` 决定各行初始是否展开。子任务缩进显示，不参与筛选和分组。 |
| 列 | `config.columns` 决定初始列；没有时与表格一样显示页面状态、全部属性，以及视图显示负责人时的负责人。已移除属性的引用被丢弃。“列”按钮打开包含状态、负责人和全部属性的勾选列表。 |
| 行内状态修改 | `status` 或 `select` 单元格是一个下拉框，选项为该列已存储的值，修改会调用 `onCell(pageId, propertyId, text, expectedText)` 属性。调用期间控件禁用；结果为 `false` 或被拒绝时保留已存储的值，并在原位显示提示。没有 `onCell` 时单元格只读。页面状态（`$status`）由任务执行派生，不在此处编辑。 |
| 单元格文本 | 与表格一致地计算：创建时间、最后编辑、短 id、关联（行标题）以及 `count` 和 `sum` 汇总。人员显示可选属性 `members` 中的名称，否则显示已存储的 id。 |

分组、列和折叠的选择只保存在打开的视图中，不会写回已保存的视图，切换视图会重置它们。

### 看板视图

`board` 渲染器以键 `board` 和 `space-board` 词典注册。它将数据库行组织为状态列，并支持按第二属性或负责人成员进行可选泳道分组。列与卡片均使用虚拟化窗口计算，水平与垂直渲染开销随视口大小而非数据总量变化。

| 部分 | 行为 |
|---|---|
| 列 | 派生自配置的 `columnBy` 状态或选择属性；未配置时回退到第一个状态或选择属性，或任务状态（`$status`）。空值归入“未分类”列。跨列拖拽卡片通过 `onCell` 更新其列属性值。 |
| 泳道 | 由 `swimlaneBy` 配置的可选分组。当设为 `assignee` 或成员属性时，按成员分组为可折叠泳道。未分配的卡片归入“未分配”泳道。 |
| WIP 限制 | 由 `config.wipLimits` 为每列配置的工作在制品上限。超出上限时在列标题显示溢出视觉标记与警告徽标。 |
| 拖拽分配 | 将卡片拖入分配架中的成员头像，通过 `onCell` 为该卡片分配成员。分配给常驻 agent 绝不自动开始执行；卡片显示等待确认标记并提示需用户显式确认。 |

### 活动视图

添加数据库视图时选择 **活动**。时间线按时间倒序列出当前查看者可读的 Space 活动。可以从活动行打开相关页面，或选择 **更多** 加载更早的记录。新视图默认包含所有动作和参与者。展开 **活动筛选条件**，选择动作以及所有参与者、仅人类、仅 Agent 或指定 Space 成员。选择 **保存** 将筛选条件应用到视图。筛选条件保存在 `config.actions` 和 `config.actors` 中。渲染器通过 `space.activity.timeline` 将筛选条件和宿主提供的 `openOrigin` 处理器交给 Space 界面。带有驻留记录来源的代理行显示“为什么”；没有来源的行不显示。

### 安装提示

交给插槽的已保存视图没有已注册的渲染器时，用提示替代该视图。提示说明此视图不可用，并请用户在“插件”页面安装或启用能显示它的插件。提示从不编辑已保存的视图，空间账本也会拒绝写入类型没有已注册校验器的视图。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Client 导出通过 Cordis 效果注册语言词典和 `space.database.view` 的一个占用者。该占用者声明子插槽 `space.view`，以视图的类型作为条目键渲染它，并以安装提示作为回退。销毁插件 fiber 会移除这两项注册。

| 文件 | 作用 |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | 语言词典与插槽注册 |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` 的插槽声明；所有者属性来自数据库页面 |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | 按视图类型分发 |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | 无渲染器视图的提示 |
| [`src/client/locales.ts`](src/client/locales.ts) | 中英文提示与选择器文案 |
| [`src/member/MemberPicker.tsx`](src/member/MemberPicker.tsx) | 可搜索的人类与常驻 agent 选择器 |
| [`src/member/MemberAvatar.tsx`](src/member/MemberAvatar.tsx) | 圆形（人类）或圆角方形（agent）头像 |
| [`src/index.ts`](src/index.ts) | 不做任何事的 Host 入口 |
| [`src/list/mount.ts`](src/list/mount.ts) | `registerListView`：`list` 渲染器与 `space-list` 词典 |
| [`src/list/ListView.tsx`](src/list/ListView.tsx) | 列表网格、工具栏、窗口化与行内状态编辑 |
| [`src/list/model.ts`](src/list/model.ts) | 纯函数：设置、单元格文本、筛选、排序、分组与子任务展平 |
| [`src/list/window.ts`](src/list/window.ts) | 固定行高窗口化 |
| [`src/list/locales.ts`](src/list/locales.ts) | 列表中英文文案 |
| [`src/board/mount.ts`](src/board/mount.ts) | `registerBoardView`：`board` 渲染器与 `space-board` 词典 |
| [`src/board/BoardView.tsx`](src/board/BoardView.tsx) | 看板列、泳道、WIP 溢出、拖拽换列与成员分配架 |
| [`src/board/model.ts`](src/board/model.ts) | 纯函数：列派生、泳道、成员提取与 WIP 检查 |
| [`src/board/window.ts`](src/board/window.ts) | 列与卡片虚拟化窗口计算 |
| [`src/board/locales.ts`](src/board/locales.ts) | 看板中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [空间账本](../../workspace/space/README.zh.md) — 已保存视图类型、校验和视图类型注册表。
- [空间客户端](../../client/ui-space/README.zh.md) — 已发布的数据库页面，拥有 `space.database.view`。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **其他视图类型** — `gantt`、`workload`、`calendar`、`form` 或插件注册的视图在安装渲染器之前显示安装提示。
- **列表数据来自页面** — 插槽所有者属性目前不携带成员列表和单元格保存回调，因此 `members` 和 `onCell` 是可选的：在数据库页面提供它们之前，人员单元格显示已存储的 id，状态单元格只读。
- **公式** — 公式单元格显示其已存储的表达式，而不是计算结果。
- **列表选择不保存** — 分组、列和已折叠的分组在切换视图或重新加载时重置。
- **没有本包时** — 数据库页面对无法绘制的类型的视图显示通用提示，已保存的视图保持不变。
- **不显示提供者名称** — 提示不指出渲染该视图的插件；用户在“插件”页面查找。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
