---
description: "按圈子显示成员、角色、心跳和自主权，并提供编制页面：需求单、试用期、评分卡、离职和复聘。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

[English](README.md) | 中文

## 概述

本包加入组织图页面和编制页面。两者都是带侧栏入口的 Web 主面板，各有 Host 控制器：`orgChart` 和 `workforcePage`。组织图页面把圈子列成两行，把所选圈子显示为一块含成员、角色、心跳和自主权的填充底，并在点击常驻智能体成员时打开其档案。编制页面起草并审批需求单，显示试用期结果、评分卡和改进目标，引导办理离职，并列出已归档成员以便复聘。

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

在挂载了 [`org`](../org/README.zh.md)、[`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、[`workforce`](../workforce/README.zh.md)、[`human-inbox`](../human-inbox/README.zh.md)、空间注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md) 的 Host 上挂载 Host 半部；缺少服务会在加载时失败。把本包作为 Web Client 插件启用后，侧栏会出现「组织图」和「编制」。浏览器半部等待 `remote.orgChart` 和 `remote.workforcePage`，因此在两个控制器都挂载之前页面保持闲置。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
    workforce:
      inboxScanLimit: 500
      requisitionLimit: 200
      maxTextLength: 2000
      maxListItems: 50
```

每次调用都需要通过 `space-peer-auth` 登录的空间成员。Host 拒绝其他调用者，页面会提示成员先登录。已登录成员的证明只有在 `orgChart/getChart` 和每个 `workforcePage/*` 方法都列入该包的精确一元允许列表时才会到达控制器。编制控制器还要求调用者是其空间中的活跃人类 principal。

### 配置

所有字段可选。组织图页面读取 `orgChart`；编制页面读取 `workforce`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `orgChart.ledgerReadLimit` | 1000 | 每个常驻智能体为今日费用读取的职责台账条数上限。 |
| `orgChart.budgetNearPercent` | 90 | 今日费用达到每日费用上限的该百分比时，显示将超支。 |
| `workforce.inboxScanLimit` | 500 | 每次调用为查找待处理的离职和复聘申请而扫描的收件箱条目数上限。 |
| `workforce.requisitionLimit` | 200 | 一次列表调用返回的需求单数上限。 |
| `workforce.maxTextLength` | 2000 | 需求单或申请中单个文本字段的最大长度（UTF-16 码元）。 |
| `workforce.maxListItems` | 50 | 需求单一个列表字段接受的最大条目数。 |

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

圈子选择器是 roving tabindex 列表：所选圈子是唯一的 Tab 停靠点，上、下、Home 和 End 选中并聚焦相邻圈子。列表带有可访问名称，被截断的圈子名以 `title` 保留完整文本，在常驻智能体档案中按 Esc 返回组织图。行、图标按钮和编制页字段显示 `:focus-visible` 焦点环。宽度低于 520px 时，两个页面使用 20px 栏边距和换行的行，375px 下没有横向滚动。编制页的申请表单、决定视图和离职向导可用 Esc 关闭并把焦点交还打开它的控件。请求进行中、输入法组合期间以及在原生选择框中，Esc 被忽略。已输入内容时需要再按一次 Esc 才会放弃。在常驻智能体档案中，来自输入框或事实纠正编辑器的 Esc 不会离开档案。编制页签的行数超过 `longListThreshold`（正整数属性，默认 100，无效值抛出 `OrgConfigError`）时使用 `content-visibility: auto`。未做真实浏览器验证；jsdom 测试覆盖角色、标签和按键。

### 编制页面显示内容

页面有三个标签页。需求单对其人类提交人和收件箱中审批请求的接收人可见。常驻智能体仅在成员可读取其人格页时出现，规则与组织图页面相同。

| 部分 | 来源与行为 |
|---|---|
| 需求单 | `ctx.workforce.requisitions()`，最新在前。一行打开审批视图，显示目的、理由、访问范围、工具、预算、版本，以及承载同一请求的收件箱条目编号。批准和驳回以该成员和所示版本调用 `decide`；由编制服务结算收件箱条目。新需求单通过表单起草（岗位、圈子、目的、理由、长期或临时及天数、职责、技能、工具、按 `kind:id:access` 每行一项的访问范围、每日费用上限）。 |
| 常驻成员 | 未归档的记录，显示状态、试用期结果、评分卡和改进目标。评分卡按记录历史列出评审周期，连续两期未达标时给出警告。 |
| 离职 | 面向在岗、改进中和休眠成员的向导。第一步预览交接对象（圈子协调人）、知识导出（由章程生成的草稿页）和撤销内容（访问范围、值守、预算）。第二步把申请发到负责人的收件箱。在负责人批准之前不会有任何变化；批准后执行离职。已批准申请后停在离职中的成员提供「继续」。 |
| 已归档 | 已归档成员及归档日期。填写复聘理由会向负责人发出申请；待处理的申请可就地批准或拒绝，批准后重新组建该成员。 |

在此作出的决定会以该成员身份记录在收件箱中，因此和其他决定一样出现在收件箱里；已在收件箱作出的决定会被沿用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

批准前会核对当前成员记录，再关闭收件箱条目。过期的待处理提案仍可驳回，即使收件箱条目已经批准；已执行但尚未完成的离职可继续执行。

Host 入口 `apply` 把 `OrgChartController` 挂到 `orgChart` 命名空间，把 `WorkforceController` 挂到 `workforcePage`；后者不能叫 `workforce`，因为那是编制服务自己的名称。`getChart` 从 `ctx.verifiedSpaceMember` 读取已核验成员，再从 `ctx.org` 组装圈子，从空间注册表取名称，从职责台账、`ctx.duties.isPaused` 和现场 Agent 注册表推导心跳，并从各常驻智能体章程读取自主权。它不改变任何状态。`WorkforceController` 把 `ctx.workforce` 和 `ctx.humanInbox` 适配给已登录成员：编制服务没有申请列表，所以它从成员的收件箱读取待处理的离职和复聘申请，并把服务拒绝以 `workforce/refused` 及服务的错误码报告。浏览器半部渲染返回的视图，并把每次失败的调用映射为带「重试」按钮的本地化提示。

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
| [`src/workforce/controller.ts`](src/workforce/controller.ts) | 编制控制器及其配置 |
| [`src/workforce/types.ts`](src/workforce/types.ts) | 线上类型和 `workforce/*` 错误码 |
| [`src/workforce/port.ts`](src/workforce/port.ts) | `workforcePage` Remote 命名空间的类型视图 |
| [`src/workforce/mount.ts`](src/workforce/mount.ts) | 文案、主面板和侧栏注册 |
| [`src/workforce/Workforce.tsx`](src/workforce/Workforce.tsx) | 页面外壳、加载和标签页 |
| [`src/workforce/RequisitionsTab.tsx`](src/workforce/RequisitionsTab.tsx) | 需求单列表、表单和审批视图 |
| [`src/workforce/ResidentsTab.tsx`](src/workforce/ResidentsTab.tsx) | 生命周期详情和评分卡 |
| [`src/workforce/OffboardingWizard.tsx`](src/workforce/OffboardingWizard.tsx) | 离职预览和申请 |
| [`src/workforce/ArchivedTab.tsx`](src/workforce/ArchivedTab.tsx) | 归档、复聘和申请决定 |
| [`src/workforce/model.ts`](src/workforce/model.ts) | 失败消息和表单解析 |
| [`src/workforce/locales.ts`](src/workforce/locales.ts) | 中英文文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [组织注册表](../org/README.zh.md) — 圈子、角色和任命。
- [常驻智能体档案](../client-ui-resident/README.zh.md) — 从成员行打开的档案页。
- [职责](../duty/README.zh.md) — 准入台账和暂停。
- [编制](../workforce/README.zh.md) — 需求单、生命周期状态和审批守卫。
- [人类收件箱](../human-inbox/README.zh.md) — 审批请求在此作出决定。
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
- **评分卡来自评审历史** — 页面显示每条编制记录上登记的评审周期。双周指标卡（验收率、每次验收任务成本、期限遵守）还没有读取方。
- **离职预览来自章程** — 预览从常驻智能体章程推导导出和撤销内容。未完成任务和承诺的数量、总线订阅以及指定继任者的交接，需要编制服务尚未提供的读取接口；交接对象是圈子协调人。
- **仅显示收件箱条目编号** — 需求单显示其收件箱条目编号；页面不会跳转到收件箱。
- **不在常驻档案中** — 评分卡显示在编制页面；`resident.profile` 槽位由另一个包拥有。
- **待处理申请经由收件箱** — 离职和复聘申请通过扫描成员收件箱中至多 `workforce.inboxScanLimit` 条目找到，不翻页。非收件人看不到申请；收件人超过该上限的较早申请也无法在本页查看或执行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
