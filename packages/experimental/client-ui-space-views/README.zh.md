---
description: "通过注册在插槽中的各视图类型渲染器显示空间已保存视图，自行绘制列表、看板、甘特、负载、日历、活动和表单视图，没有插件渲染的类型显示安装提示。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

[English](README.md) | 中文

## 概述

本包占用空间数据库页面的 `space.database.view` 插槽，并声明按键插槽 `space.view`。渲染器按视图类型注册。数据库页面把已注册的视图交给该插槽，其他类型显示安装提示。列表、看板、甘特、负载、日历和活动各自绘制已保存的布局。表单为已登录成员保存标题和选定字段，并且只运行该视图列出的自动化。本包还导出成员选择器和头像组件。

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

将本包作为 Web 客户端插件和 Host 插件启用。Host 在 `ctx.form` 上提供 `form/submit`。表单一节中的每项上限都有默认值。浏览器一侧注册视图时不等待该服务，并在有人提交时读取 `remote.form`。哪些类型可以保存由空间账本决定，见[已保存视图类型](../../workspace/space/README.zh.md#saved-view-kinds)。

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

### 甘特视图

`gantt` 渲染器以键 `gantt` 和 `space-gantt` 词典注册。条形使用已保存的 `config.start` 与 `config.due` 属性。两个值都要以 `YYYY-MM-DD` 开头才会画出条形；其他文本留在行上，不画条形。依赖是完成到开始。`config.dependencies` 为 `project-graph` 时读取可选的 `blockedBy` 属性，或者读取某个属性的单元格文本，其中用逗号分隔阻塞该行的页面 id。关键路径是去掉依赖循环之后总时差为零的条形。一条竖线标出今天。拖动条形时，开始日期和截止日期移动相同的天数。新日期破坏完成到开始的链接时，图表在原位显示警告。只渲染视口附近的行，并且仅在渲染行、缩放或日程变化时重新计算依赖曲线，因此 2,000 行的日程仍只绘制可见行（[基准](../../../benchmarks/space-views/README.zh.md)）。跨越这些行的依赖仍会画出曲线。被拖动的条形在保存期间停留在新位置，保存失败时回到已存储的日期。保存和依赖提示位于日程上方，不会随滚动消失。条形设置 `touch-action: none` 以支持触摸拖动，指针被取消时放弃拖动。每个条形是网格单元格中的按钮，并由说明方向键的提示描述，方向键将其移动一天。关键路径遍历使用自己的栈，因此很长的依赖链不会溢出调用栈。条形带 1 px 边框，使其在浅色和深色主题下与日程背景的对比度达到 3:1。缩放和“转到今天”是图标按钮。日程在视图内部滚动。

| 部分 | 行为 |
|---|---|
| 条形 | 数据库的每一行（含后代）占一行。有日期的行按开始、截止、标题、id 排序。无日期的行排在后面。 |
| 依赖 | `project-graph` 使用 `blockedBy`：每个页面，以及阻塞它的页面。属性引用使用该单元格。属性已被移除时不画箭头。自身链接和未知 id 被忽略。 |
| 关键路径 | 含首尾日的工期进入完成到开始的遍历。总时差为零的条形使用强调色。循环会被报告，其回边不进入这次遍历。 |
| 今天 | 标记使用可选的 `today` 日序号，否则使用查看者的本地日期。时间刻度始终包含这一天。 |
| 拖拽 | 条形按整天移动，并通过可选的 `onCell` 写入开始和截止日期属性。没有 `onCell` 时，图表发出警告并保留已存储的日期。截止日期写入失败时会恢复原来的开始日期。恢复失败时，提示写明开始日期已保存、结束日期未保存。 |
| 窗口 | 行高 56 px。视口之外再加少量预渲染行，其余行不渲染。跨越视口的依赖仍会画出曲线。 |

### 负载视图

`workload` 渲染器以键 `workload` 和 `space-workload` 词典注册。它列出成员的计划工时与每周容量之比，以及智能体的每日预算使用与并发。`config.capacity` 为 `fixed`（所有人共用一个 `hoursPerWeek`）或 `property`（每人各自的每周工时，由宿主提供）。`config.window` 为 `week` 或 `month`；容量乘以时间范围包含的周数，`week` 为 1，`month` 为 4，宿主传入 `windowWeeks` 时以其为准。`config.members` 保留全部成员、人类、智能体或所选成员 id。配置无法读取的视图显示提示，不显示数字。

页面必须以属性提供数据，因为数据库页面目前不传这些数据：

| 属性 | 含义 |
|---|---|
| `people` | 每位人类的 `{ id, name, plannedHours, capacityHours? }`。`capacityHours` 是每周容量，仅 `property` 来源读取。 |
| `agents` | 每个常驻智能体的 `{ id, name, budgetUsed, budgetLimit, running, maxConcurrency, unit? }`。上限为 null 表示未设置。 |
| `windowWeeks` | 可选，时间范围的周数。不是大于零的有限数时被忽略，改用该时间范围的默认值。 |
| `loading`、`error`、`onRetry` | 加载状态。只有传入 `onRetry` 时，错误提示才显示“重试”按钮。错误优先于加载。 |

| 部分 | 行为 |
|---|---|
| 行 | 成员与智能体分为两个列表，按使用率从高到低，再按名称和 id 排序。没有上限的行排在后面。上限为零且使用量大于零的行排在最前并视为超出；零使用量对零上限视为在容量内。智能体的使用率取预算比与并发比中较高者。 |
| 仪表 | 每个比率是一个带名称、数值文本和可见百分比的 `meter`。条形最多到 100%，文本保留真实百分比。超过 100% 时增加“超出容量”字样并使用错误色填充，因此颜色不是唯一信号。对零上限，视图显示真实数字和该文字，不显示百分比。 |
| 状态 | 配置无法读取、加载中、出错和列表为空，都在视图内以文字显示。 |
| 布局 | 行是卡片，网格在 390 px 宽度折为单列，没有横向滚动。 |

### 日历视图

`calendar` 渲染器以键 `calendar` 和 `space-calendar` 词典注册。它在月网格或周网格中按日期属性绘制数据库行，以及页面提供的例会场次。`config.date` 是一个属性 id，或 `[开始, 结束]` 属性对，此时行跨越两者之间的每一天；`config.colorBy` 指定一个属性，其文本在当天列表中作为标签显示（不使用颜色）；`config.includeRituals` 控制是否显示例会场次。配置无法读取，或日期属性已不存在时，显示提示而不显示网格。月或周范围是工具栏上的选择，不会保存。

页面必须以属性提供数据，因为数据库页面目前不传这些数据：

| 属性 | 含义 |
|---|---|
| `occurrences` | 每个例会场次的 `{ id, kind, title, at, circleName? }`：`kind` 是例会类型（`standup`、`weekly-review`、`monthly-objectives`、`sprint-planning`、`sprint-review`、`incident`、`retro`；其他值显示通用的“例会”标签），`at` 是计划时刻的毫秒时间戳，例如来自例会排程。仅当 `config.includeRituals` 为 true 时绘制。本视图不引入例会 Host 服务。 |
| `timeZone` | IANA 时区，决定每个时刻落在哪一天、例会时间按 `HH:mm` 显示，以及哪天是今天。默认为查看者浏览器的时区。未知时区显示提示，不显示网格。 |
| `weekStart` | 第一列的 ISO 星期，1（周一）到 7（周日）。默认为 1。其他值显示提示，不显示网格。 |
| `now` | 当前时刻的毫秒时间戳，用于今天标记。默认为视图挂载时的时间；传入它可让今天跨过午夜。 |
| `loading`、`error`、`onRetry` | 加载状态。只有传入 `onRetry` 时，错误提示才显示“重试”按钮。错误优先于加载。 |

| 部分 | 行为 |
|---|---|
| 日期 | 行日期为 `YYYY-MM-DD`（可带 `T` 或空格分隔、不含时区的时间），是不属于任何时区的日历日期。在 `T` 或空格后带 `Z` 或偏移的时间戳，以及创建时间和最后编辑属性，按 `timeZone` 落在其本地日期。早于 0100 年和晚于 9999 年的日期不显示。没有有效开始日期的行在提示中计数。结束日期早于开始日期或无法解析时，该行只显示在开始日。 |
| 网格 | 月视图和周视图是带 `row`、`columnheader`、`gridcell` 角色的 `grid`。每一天是一个按钮，使用漫游 Tab 停靠点：方向键按日和周移动，Home 和 End 到达周的两端，翻页键按月移动（周视图按周）。越过当前月会切换月份。月外的日期也会显示并可导航。 |
| 当天列表 | 激活某一天（回车、空格或点击）会在网格下方打开当天全部内容的列表并把焦点移到该列表；按 Escape 或“关闭”把焦点交还给该日。月单元格绘制 3 项，周单元格绘制 8 项，其余以“另有 N 项”计数，因此该日按钮是通往完整列表的键盘路径。跨多天的行出现在每一天，首日之后标注“续”。 |
| 行与例会 | 例会场次带有“例会”字样及其类型和 `HH:mm` 时间；行没有此标签，在当天列表中标为“行”。虚线边框只是辅助提示，区分靠文字。 |
| 今天 | 单元格显示“今天”字样和 `aria-current="date"`。 |
| 上限 | 最多处理 20,000 个行与场次之和，提示会报告被丢弃的数量；没有有效日期的行计为无日期，不计为丢弃。每天最多列出 100 项，提示给出总数。只对可见范围分组。 |
| 窄容器 | 宽度小于 520 px 时，网格由只含有项目的日期议程列表取代，因此 390 px 视口没有横向滚动。 |
| 状态 | 配置无法读取、日期属性缺失、未知时区、周起始日无效、加载中、出错和日历为空，都在视图内以文字显示。 |

### 活动视图

添加数据库视图时选择 **活动**。时间线按时间倒序列出当前查看者可读的 Space 活动。可以从活动行打开相关页面，或选择 **更多** 加载更早的记录。新视图默认包含所有动作和参与者。展开 **活动筛选条件**，选择动作以及所有参与者、仅人类、仅 Agent 或指定 Space 成员。选择 **保存** 将筛选条件应用到视图。筛选条件保存在 `config.actions` 和 `config.actors` 中。渲染器通过 `space.activity.timeline` 将筛选条件和宿主提供的 `openOrigin` 处理器交给 Space 界面。带有驻留记录来源的代理行显示“为什么”；没有来源的行不显示。

### 表单视图

`form` 渲染器使用 `space-form` 词典，注册在键 `form` 下。提交时先用 `createPage` 在表单所属数据库下创建内容页，再用 `setProperty` 写入每个字段，两次都以登录成员的身份进行。控制器不调用 Space 的 `submitForm`，也不传入空参与者或宿主的 `owner` 标记。标记以纯文本存储和显示。

| 部分 | 行为 |
|---|---|
| 配置 | `null` 表示仅成员、一个标题、不运行自动化。其他值必须恰好是 `{ fields, submitter, onSubmit }`。已保存的重复标识按顺序只保留一次。无法使用的配置显示提示并且不提交。一次提交里的重复字段会被拒绝。 |
| 谁可以提交 | `members` 允许有效的所有者、管理员或成员。`guests` 和 `public-link` 也允许有效访客。`public-link` 不接受未登录的调用者。创建页面前，Space 会再次检查对该数据库的写入权限。 |
| 字段 | 显示的属性类型为 text、number、select、multi-select、status、date、person、checkbox、url、email、phone 和 member。其他已配置标识，包括 `$` 字段以及 formula、rollup、file、relation 和 button，只计数并省略。人员和成员的回答是纯文本。空文本省略。制表符、换行和回车可以保留；其他控制字符会被拒绝。 |
| 一次回复 | 在回复完整保存或标题冲突之前，浏览器保持同一个请求标识。同一标识和同一标题延续同一页面。该标识配上不同标题会冲突，并且不会新建页面。页面存在之前的拒绝不会写入任何内容。 |
| 自动化 | 每个被接受的字段都存储之后，控制器列出范围包含新页面的、已启用的原生 `form.submitted` 规则。只有当每一条这样的规则都列在 `onSubmit` 中时才调用 `ingest`。否则跳过摄入，提示说明自动化没有运行。事件标识是 `form:` 加回复页面标识，因此两位成员发送相同的请求标识也会得到不同的自动化事件，而同一次回复的重试会被去重。信任级别是 `untrusted`，`data` 只携带 `formPageId`。未知的祖先，或长于 `maxScopeDepth` 的链路，都算在范围内。 |
| 失败 | 字段没有存下、页面已存在之后取消，或自动化出错，都会保留页面并且不摄入。已输入的文字留在表单里。再次提交使用同一个请求标识；标题冲突之后会开始一个新标识。 |

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-space-views'
  config:
    maxTitleChars: 200
    maxFieldChars: 8000
    maxFields: 40
    maxAutomations: 10
    maxScopeDepth: 16
    maxSubmissionsPerWindow: 30
    submissionWindowMs: 60000
    maxConcurrentSubmissions: 3
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxTitleChars` | 200 | 标题的最多字符数。原始标题和去掉两端空白后的标题都必须放下。最多 300，即 Space 页面标题上限。 |
| `maxFieldChars` | 8000 | 单个字段在去掉两端空白之前的最多字符数。 |
| `maxFields` | 40 | 已配置字段的最多数量，也是一次提交中字段的最多数量。 |
| `maxAutomations` | 10 | 表单上保存的自动化标识的最多数量。 |
| `maxScopeDepth` | 16 | 判断规则是否在范围内时最多向上走的祖先数。 |
| `maxSubmissionsPerWindow` | 30 | 一位成员在一个窗口内最多可开始的提交数，重试也计入。 |
| `submissionWindowMs` | 60000 | 该窗口的毫秒长度。 |
| `maxConcurrentSubmissions` | 3 | 一位成员同时最多可运行的提交数。 |

`form/submit` 在 Space 对等一元允许列表上，因此已验证成员的证明能到达控制器。已保存表单的字段或自动化列表超过这些上限时，会在创建页面之前被拒绝。成员超过频率或并发上限时，会在任何读写之前以 `form/rate-limited` 被拒绝；计数保存在宿主进程内存中，按空间和成员区分。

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
| [`src/index.ts`](src/index.ts) | 把表单控制器挂到 `ctx.form` 的 Host 插件 |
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
| [`src/gantt/mount.ts`](src/gantt/mount.ts) | `registerGanttView`：`gantt` 渲染器与 `space-gantt` 词典 |
| [`src/gantt/GanttView.tsx`](src/gantt/GanttView.tsx) | 甘特行、条形、今天标记、拖拽与依赖警告 |
| [`src/gantt/model.ts`](src/gantt/model.ts) | 纯函数：日期、阻塞关系、关键路径与日期写入 |
| [`src/gantt/window.ts`](src/gantt/window.ts) | 行窗口、日刻度与依赖曲线 |
| [`src/gantt/locales.ts`](src/gantt/locales.ts) | 甘特中英文文案 |
| [`src/workload/mount.ts`](src/workload/mount.ts) | `registerWorkloadView`：`workload` 渲染器与 `space-workload` 词典 |
| [`src/workload/WorkloadView.tsx`](src/workload/WorkloadView.tsx) | 成员与智能体卡片、仪表，以及加载、错误和空状态 |
| [`src/workload/model.ts`](src/workload/model.ts) | 纯函数模型：配置、容量比、成员过滤、排序和数字文本 |
| [`src/workload/locales.ts`](src/workload/locales.ts) | 负载视图中英文文案 |
| [`src/calendar/mount.ts`](src/calendar/mount.ts) | `registerCalendarView`：`calendar` 渲染器与 `space-calendar` 词典 |
| [`src/calendar/CalendarView.tsx`](src/calendar/CalendarView.tsx) | 月和周网格、当天列表、议程回退与加载状态 |
| [`src/calendar/model.ts`](src/calendar/model.ts) | 纯函数模型：配置、时区与周起始日、网格、项目、上限和按日分组 |
| [`src/calendar/locales.ts`](src/calendar/locales.ts) | 日历中英文文案 |
| [`src/form/controller.ts`](src/form/controller.ts) | `form/submit`：成员复查、页面、字段和自动化计划 |
| [`src/form/failure.ts`](src/form/failure.ts) | 把 Space 失败映射为表单远程错误 |
| [`src/form/plan.ts`](src/form/plan.ts) | 范围遍历和 `onSubmit` 允许列表 |
| [`src/form/model.ts`](src/form/model.ts) | 配置、可写字段和提交检查 |
| [`src/form/mount.ts`](src/form/mount.ts) | `registerFormView`；用户提交时读取 `remote.form` |
| [`src/form/FormView.tsx`](src/form/FormView.tsx) | 表单、提示，以及在完整保存前保留的回答 |
| [`src/form/locales.ts`](src/form/locales.ts) | 表单中英文文案 |
| [`src/form/port.ts`](src/form/port.ts) | 客户端端口 `remote.form` |
| [`src/form/types.ts`](src/form/types.ts) | 线上类型，作为 `./types` 子路径发布 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [空间账本](../../workspace/space/README.zh.md) — 已保存视图类型、校验和视图类型注册表。
- [空间客户端](../../client/ui-space/README.zh.md) — 已发布的数据库页面，拥有 `space.database.view`。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。
- [自动化](../automations/README.zh.md) — 表单可以摄入的 `form.submitted` 规则。
- [空间对等身份](../space-peer-auth/README.zh.md) — `form/submit` 一元路由。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **其他视图类型** — 插件注册的视图在安装渲染器之前显示安装提示。
- **表单编辑** — 数据库页面不传入保存视图的回调，因此表单只显示已保存的策略和字段，并不编辑它们。
- **项目图阻塞关系** — 数据库页面尚未传入 `blockedBy`，因此 `config.dependencies` 为 `project-graph` 的甘特图只绘制条形和今天标记：在宿主提供 `blockedBy` 之前没有依赖箭头、关键路径或依赖警告。`config.dependencies` 指向某个属性的甘特图从已存储的单元格文本读取阻塞关系，并绘制条形、今天标记、箭头、关键路径和依赖警告。
- **改期写入** — 数据库页面同样尚未向甘特图传入 `onCell`。拖动条形或按方向键会调用可选的 `onCell`；没有该回调时，移动显示依赖警告或只读提示，不修改已存储的日期。把 `blockedBy` 和 `onCell` 接入页面是本包之外的后续工作。
- **列表数据来自页面** — 插槽所有者属性目前不携带成员列表和单元格保存回调，因此 `members` 和 `onCell` 是可选的：在数据库页面提供它们之前，人员单元格显示已存储的 id，状态单元格只读。
- **页面提供负载数据** — 插槽属主属性目前不含工时、预算或并发数据，因此 `people` 与 `agents` 是可选属性：数据库页面提供之前，负载视图显示空列表。`property` 来源的 `capacityHours` 由宿主读取，因为视图配置没有指定工时属性。
- **页面提供日历数据** — 插槽所有者属性目前不含例会场次、时区或周起始日，因此 `occurrences`、`timeZone` 和 `weekStart` 是可选属性：数据库页面提供之前，日历只显示带日期的行，使用查看者浏览器的时区，每周从周一开始。页面必须从例会排程传入 `occurrences`，并决定时区和周起始日；本包不读取例会 Host 服务。
- **日历范围与拖动** — 月或周的选择不会保存到视图，也不能在日历中为行改期。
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
