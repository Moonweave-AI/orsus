---
description: "按圈子显示成员、角色、心跳和自主权，并提供编制页面：需求单、试用期、评分卡、离职和复聘。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-org

[English](README.md) | 中文

## 概述

在圈图或列表中搜索组织圈子、角色和成员。打开角色查看当前任职情况，或打开常驻成员档案。在编制页起草和审批招聘需求、查看试用期与评分卡、办理离职，并查找可复聘的归档成员。组织页面要求拥有绑定空间的访问权限。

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

展开空间树可看到**智能体**入口，聊天插件注册后还会显示**频道**入口。它们分别打开获授权的成员与智能体目录和聊天页。空空间不会显示示例成员或频道。

Web Host 需要 [`org`](../org/README.zh.md)、[`resident`](../resident/README.zh.md)、[`duty`](../duty/README.zh.md)、Space 注册表和 [`space-peer-auth`](../space-peer-auth/README.zh.md)。人力页面还需要 [`workforce`](../workforce/README.zh.md) 和 [`human-inbox`](../human-inbox/README.zh.md)。启用本包会在侧边栏导航的「组织」分组中添加「组织架构」「成员与智能体」和「编制」（分组由 [`ui-sidebar`](../../client/ui-sidebar/README.zh.md) 负责）。「成员与智能体」汇总当前空间成员和有权查看的常驻智能体。可以按类型、圈子、状态或姓名筛选，再查看成员的 Space 角色与可见组织岗位，或打开常驻智能体档案。浏览器插件在注册页面前挂载生成的 `remote.orgChart` 和 `remote.workforcePage` 方法，卸载时撤回这些方法。

启用[协作总线](../agent-bus/README.zh.md)后，组织所有者可以按圈子查看近期交接，向可用的常驻智能体派发任务目标，并冻结或恢复线程的后续发送。「看门狗与治理」显示已送达所有者收件箱、与当前视图中常驻智能体有关的未处理[看门狗](../watchdog/README.zh.md)告警。

组织所有者可以在「组织架构」或「成员与智能体」中打开「团队模板」，将团队名册或单个常驻智能体的名称和岗位导出为 BotMRR v2 Markdown。导入时先核对名册并映射本地岗位，再为目标圈子创建待提交的招聘草稿。组建时会保持默认例程停用。

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-org'
  config:
    spaceId: space-1
    orgChart:
      ledgerReadLimit: 1000
      budgetNearPercent: 90
    workforce:
      inboxScanLimit: 500
      requisitionLimit: 200
      maxTextLength: 2000
      maxListItems: 50
```

组织图只向配置中指定的 Space 内已登录且仍有效的组织所有者开放。组织所有者由 [`org`](../org/README.zh.md) 的 `ownerPrincipal` 精确指定。省略 `spaceId` 时，Host 拒绝组织数据请求。成员身份或权限失效时，浏览器撤回已加载的内容。

### 配置

组织图读取 `spaceId` 和 `orgChart`。编制的实验实现读取 `workforce`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `spaceId` | 未绑定 | 允许访问该 Host 组织的 Space 标识。 |
| `orgChart.ledgerReadLimit` | 1000 | 常驻智能体没有付款账户时，用于判断预算警告的职责台账条数上限。 |
| `orgChart.budgetNearPercent` | 90 | 今日费用达到每日费用上限的该百分比时，显示将超支。 |
| `workforce.inboxScanLimit` | 500 | 每次调用为查找待处理的离职和复聘申请而扫描的收件箱条目数上限。 |
| `workforce.requisitionLimit` | 200 | 一次列表调用返回的需求单数上限。 |
| `workforce.maxTextLength` | 2000 | 需求单或申请中单个文本字段的最大长度（UTF-16 码元）。 |
| `workforce.maxListItems` | 50 | 需求单一个列表字段接受的最大条目数。 |

### 页面显示内容

组织架构图和列表按圈子层级显示岗位及任职者。组织图汇总已有任职者的岗位比例，并给出画布状态的图例。搜索匹配圈子、岗位或成员。拖动画布空白处或在缩略图上选择位置可平移。图获得焦点时，使用方向键平移、加号或减号缩放，按 0 适应视图。列表可以按空缺或任职者类型筛选。选择圈子或岗位可打开详情侧栏，点选其中的常驻成员可打开档案，「自主程度」菜单可以直接打开该常驻成员的操作授权。空缺岗位可开启招聘会话，申请表会带入岗位名称、圈子、目的与职责。组织所有者可管理圈子、岗位和任职，查看圈子版本记录，恢复已保存的圈子字段或已归档的圈子。结束任职需要按住确认按钮。

| 部分 | 来源与行为 |
|---|---|
| 圈子 | `ctx.org` 中的每个圈子，按注册表插入顺序。上级圈子存在时显示其名称。 |
| 角色 | 所选圈子的角色。空岗仍留在角色列表中，没有成员行。 |
| 成员 | 在岗任命。人类名称在空间 principal 有显示名时使用该名。常驻智能体仅在成员可读取其人格页、未被归档、且属于该成员所在空间时列出。 |
| 心跳 | 某个线程有正在运行的 Agent 时为运行中。职责准入已暂停，或今日已记录费用达到、或达到 `budgetNearPercent` 的每日费用上限时为需要关注。其余为空闲。圈子取其可见常驻成员中最严重的一档。 |
| 自主权 | 章程各操作类别中的最高级别。圈子取可见常驻成员中的最高值。 |
| 档案 | 点击常驻智能体即用该 id 打开 `resident.profile`。返回回到组织图。没有常驻档案插件时，页面显示档案不可用。 |

「今天」从 Host 时区的午夜开始。

圈子使用 roving tabindex，通过上、下、Home 和 End 聚焦或选择圈子。角色和展开控件也可使用键盘。列表带有可访问名称，被截断的圈子名以 `title` 保留完整文本，在常驻智能体档案中按 Esc 返回组织图。行、图标按钮和编制页字段显示 `:focus-visible` 焦点环。宽度低于 520px 时，两个页面使用 20px 栏边距和换行的行，375px 下没有横向滚动。编制页的申请表单、决定视图和离职向导可用 Esc 关闭并把焦点交还打开它的控件。请求进行中、输入法组合期间以及在原生选择框中，Esc 被忽略。已输入内容时需要再按一次 Esc 才会放弃。在常驻智能体档案中，来自输入框或事实纠正编辑器的 Esc 不会离开档案。编制页签的行数超过 `longListThreshold`（正整数属性，默认 100，无效值抛出 `OrgConfigError`）时使用 `content-visibility: auto`。原生 Web 测试通过 Loader 验证所有者读取组织架构和创建圈子。

### 编制页面显示内容

创建菜单与编制页的招聘操作会打开招聘会话，预填草稿提示词并提供结构化申请表。组织架构中的「新建智能体」可直接打开结构化表单，也可继续在原生会话中起草。表单并排设置每日美元和 token 上限，并提供费用快捷选项。提交后，申请进入人工审批。同一位获授权的成员从编制或收件箱打开需求单，会进入同一个原生审阅会话。下线入口打开原生创建者对话，成员在其中选择常驻成员，并在提交前审阅实际的交接和撤权事项。下线标签页显示待处理或中断的流程，并可打开已完成的下线回执。详情按顺序标出已完成、失败和待执行的阶段。Host 记录中断后，详情在时间线上方说明停止位置，继续操作位于抽屉底部。已归档标签页也可打开这些回执。试用期标签页显示已安排的评审时间，以及已记录的通过率和评估任务数。所有者在同一评审侧栏选择操作、填写所需字段，并在底部确认。所有者可以延期、记录结果、设置改进目标或终止试用。

招聘需求可以记录 Host 提供的模型、多行系统提示词、技能、MCP 服务和插件。待审批的招聘需求可以修订。招聘时先为已配置的岗位（例如 Analyst）提交需求单，由组织所有者批准，然后在已批准的需求单中选择**装配常驻智能体**。装配中断后可在同一份需求单中重试。组织所有者在常驻智能体的生命周期详情中记录试用期结果并启动改进计划。收件人可以在下线请求对应的工作区会话中审阅并决定审批。该决定记录在人类收件箱的同一审批条目。

页面有招聘、试用期、下线和已归档四个标签页。招聘页汇总编制进度，按待决定、组建中和已处理分列显示需求单。招聘漏斗比较当前可见需求单所到达的阶段，上一阶段有记录时显示转化比例。需求单对其人类提交人和收件箱中审批请求的接收人可见。侧栏标记显示当前成员可决定的招聘和下线申请数。常驻智能体仅在成员可读取其人格页时出现，规则与组织图页面相同。

| 部分 | 来源与行为 |
|---|---|
| 需求单 | `ctx.workforce.requisitions()`，最新在前。一行打开审批视图，显示目的、理由、访问范围、工具、预算、版本，以及承载同一请求的收件箱条目编号。批准和驳回以该成员和所示版本调用 `decide`；由编制服务结算收件箱条目。新需求单通过表单起草（岗位、圈子、目的、理由、长期或临时及天数、职责、技能、工具、按 `kind:id:access` 每行一项的访问范围、每日费用上限）。 |
| 试用期 | 未归档的记录支持按试用期评估筛选，显示已记录的通过率、安全检查结果、评分卡和改进目标。评分卡按记录历史列出评审周期，连续两期未达标时给出警告。 |
| 离职 | 面向在岗、改进中和休眠成员的向导。五步依次填写离职原因，预览交接对象、撤销权限和知识导出，最后输入成员名确认。提交后请求发到负责人的收件箱。在负责人批准之前不会有任何变化；批准后执行离职。已批准的申请若执行中断，可在关联的评审会话和离职页按已记录的进度继续，并查看发生中断的阶段。 |
| 已归档 | 已归档成员及归档日期。填写复聘理由会向负责人发出申请；待处理的申请可就地批准或拒绝，批准后重新组建该成员。 |

在此作出的决定会以该成员身份记录在收件箱中，因此和其他决定一样出现在收件箱里；已在收件箱作出的决定会被沿用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

批准前会核对当前成员记录，再关闭收件箱条目。过期的待处理提案仍可驳回，即使收件箱条目已经批准；已执行但尚未完成的离职可继续执行。

Host 将组织图控制器挂载在 `orgChart`。控制器从 `ctx.verifiedSpaceMember` 读取当前身份，从 `ctx.org` 读取组织所有者。等待台账读取完毕后，控制器按当前分配和人设页权限筛选成员行。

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
| [`src/workforce/mount.ts`](src/workforce/mount.ts) | 文案、编制与常驻成员主面板和侧栏注册 |
| [`src/workforce/ResidentsIcon.tsx`](src/workforce/ResidentsIcon.tsx) | 常驻成员入口的侧栏图标 |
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

- **仅组织所有者可查看** — 向普通圈子成员开放前，需要在圈子分配撤销时及时撤回已加载的内容。
- **无实时更新** — 页面在打开和刷新时加载，不跟踪组织或常驻智能体的后续变化。
- **仅已记录费用** — 组织图和目录显示常驻智能体付款账户记录的模型费用。没有账户时省略费用。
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
