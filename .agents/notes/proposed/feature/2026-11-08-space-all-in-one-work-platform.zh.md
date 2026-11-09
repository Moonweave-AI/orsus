# Agent Note: 把 Space 建成全功能工作平台

Status: proposed

[English](2026-11-08-space-all-in-one-work-platform.md) | 中文

## 问题

[Space](../../../../packages/workspace/space/README.zh.md) 已经存储页面、修订、评论、授权、AI 成员、带保存视图的数据库页、属性自动化、按钮触发、任务运行和验收证据。[Space 客户端](../../../../packages/client/ui-space/README.zh.md) 展示项目工作台、团队、任务执行、AI 独立审核、核验记录、数据库表格、项目时间线和项目图。团队期望在 ClickUp 这类全功能平台上完成的工作仍发生在别处：没有列表、看板、日历、甘特或负载视图，没有首页或收件箱，没有聊天频道，没有目标，没有仪表盘，没有表单，也没有命令面板。

[常驻 Agent](../architecture/2026-11-08-resident-agents-and-duty-admission.zh.md) 和 [Agent 组织](../architecture/2026-11-08-agent-organization-and-workforce.zh.md) 增加了人类必须看到并处理的新对象：审批、草稿、需求单、评分卡、总线交接和预算状态。如果它们只出现在 Session 记录中，人类就无法监督组织；如果它们出现在另一个产品中，人与 Agent 就在不同地方工作。ClickUp 2026 年的产品展示了目标形态：一套层级，同一批任务上的多种视图，带收件箱与聊天的 Home，Planner、Goals、Dashboards、Automations，以及可以被提及、分配、私信和定时运行的 Super Agents。

## 提案

把 Space 扩展为人类与常驻 Agent 共用的工作界面。保留 Space 的页面模型；以独立插件的形式增加视图类型、字段类型、界面和一个自动化引擎。

### 层级

ClickUp 的层级映射到现有 Space 对象上。工作区是现有的 workspace 实体，空间是 Space，文件夹是用作容器的普通页面，列表是带任务模式预设的数据库页，任务是记录页，子任务是子记录。一个任务通过关系属性出现在多个列表中；它只有一个物理父页面。项目图的阶段、里程碑和依赖仍留在项目图中，由视图展示。

### 成员

所有取值为人员的字段都使用 `MemberRef`，它指向人类主体或常驻 Agent。因此负责人、协作者、审核者、关注者、聊天成员、表单处理人和仪表盘卡片作者都以相同的筛选、分组、负载和通知逻辑接受人类和 Agent。把任务分配给常驻 Agent 不会开始执行；执行前的确认保持不变。

### 视图

保存视图在现有 `table` 之外增加 `list`、`board`、`gantt`、`calendar`、`workload`、`form` 和 `activity` 类型。Host 校验每种类型的配置；客户端插件通过 `ui-slots` 为每种类型注册渲染器。视图类型联合可合并扩展。只要某个类型注册了渲染器，数据库页面就把该类型的视图交给渲染器插槽；没有渲染器的已有类型仍由页面根据扁平视图字段自行绘制，其他类型显示此视图不可用、指向“插件”页面，并且不修改保存的配置。看板和甘特视图在 2,000 条记录下保持流畅，该目标加入 `benchmarks/`。

```ts ignore-check
type PropertyRef = string
type CapacitySource = { readonly kind: 'fixed'; readonly hoursPerWeek: number } | { readonly kind: 'property'; readonly property: PropertyRef }
type MemberFilter = { readonly kind: 'all' } | { readonly kind: 'humans' } | { readonly kind: 'agents' } | { readonly kind: 'selected'; readonly memberIds: readonly string[] }
type AutomationRef = string
type ActivityKind = string

type SavedViewConfig =
  | { readonly kind: 'table'; readonly columns: readonly PropertyRef[]; readonly sort: readonly SortSpec[]; readonly filter: FilterSpec; readonly groupBy?: PropertyRef }
  | { readonly kind: 'list'; readonly groupBy: PropertyRef; readonly columns: readonly PropertyRef[]; readonly expandSubtasks: boolean; readonly filter: FilterSpec }
  | { readonly kind: 'board'; readonly columnBy: PropertyRef; readonly swimlaneBy?: PropertyRef; readonly wipLimits: Readonly<Record<string, number>>; readonly filter: FilterSpec }
  | { readonly kind: 'gantt'; readonly start: PropertyRef; readonly due: PropertyRef; readonly dependencies: 'project-graph' | PropertyRef }
  | { readonly kind: 'calendar'; readonly date: PropertyRef | readonly [PropertyRef, PropertyRef]; readonly colorBy?: PropertyRef; readonly includeRituals: boolean }
  | { readonly kind: 'workload'; readonly capacity: CapacitySource; readonly window: 'week' | 'month'; readonly members: MemberFilter }
  | { readonly kind: 'form'; readonly fields: readonly PropertyRef[]; readonly submitter: 'members' | 'guests' | 'public-link'; readonly onSubmit: readonly AutomationRef[] }
  | { readonly kind: 'activity'; readonly actions: readonly ActivityKind[]; readonly actors: MemberFilter }
```

`PropertyRef` 是视图所在数据库的属性定义 id，或 `$status` 等以 `$` 开头的系统字段。`CapacitySource` 以固定小时数（大于 0 且不超过 168）或从某个属性读取成员的每周容量。`MemberFilter` 选择全部成员、仅人类、仅 agent，或列出的成员 id。`AutomationRef` 是表单提交时运行的自动化 id，由 `ctx.automations` 解析。`ActivityKind` 是审计动作名称，`actions` 为空列表时包含所有动作。`gantt.dependencies` 是字面值 `'project-graph'`（从项目图读取依赖），或承载依赖的关系属性。`calendar.date` 是一个日期属性，或表示时间段的 `[start, end]` 日期属性对。看板 WIP 上限是正整数。`gantt`、`workload` 和 `activity` 必须有配置；`table`、`list`、`board`、`calendar` 和 `form` 也可以没有配置，此时保留扁平视图字段。

### 字段

属性定义增加成员（单选与多选）、带按列表工作流的状态、优先级、日期区间、估时、Agent 成本估计、货币、由子任务汇总的进度、关系、汇总、公式、评分、自治等级和由 Agent 填写的字段。表示“已验收”的状态只能由验收证据设置。由 Agent 填写的字段是一条自动化，其输出值记录填写的常驻 Agent 和所用来源。任务的自治等级可以降低但不能提高负责人的章程上限。

### 自动化

`ctx.automations` 把 Space 属性自动化和按钮触发与职责触发合并为一个由触发、条件和动作组成的引擎。触发包括记录创建、状态或字段变化、到期时间、评论、提及、聊天消息、表单提交、信号和 webhook。数据动作在现有的 Space 串行队列中运行。Agent 动作投递给 `ctx.duties`，并与其他职责触发一样经过分诊、准入、预算和自治检查。通过 MCP 或 HTTP 的外部动作经过自治检查，需要时变为收件箱审批。自动化保留其授权主体，并在派发时重新检查该主体的当前访问权限，与现有的属性自动化一致。

### 界面

- **首页**显示人类的到期任务、待验收项、会议、幕僚长简报，以及常驻 Agent 当前在做什么，包括心跳状态和当日预算。
- **收件箱**（`ctx.humanInbox`）在重要、其他、稍后和已清除分区中存放审批、草稿、需求单、重规划提案、提及、分配、提醒、简报和 watchdog 告警。每个条目显示其依据：触发、分诊理由、召回的事实和输出差异。
- **规划**显示带时间块的人类日历和常驻 Agent 的容量泳道。
- **聊天**（`ctx.spaceChat`）在独立的存储域中存储挂在空间、列表和项目上的频道，以及私信和群聊。投递给常驻 Agent 的消息成为来源类型为 `chat` 的 `user/message`。圈子内的总线信封以结构化卡片投影到该圈子的频道，用于交接、招标、投标、升级和决定；总线仍是来源，人类在卡片上的操作写回总线。任何消息都可以转为任务。
- **目标**（`ctx.objectives`）构成北极星、目标、关键结果和贡献项目的树。关键结果使用数值、是或否、货币或任务完成率目标，并可绑定到视图聚合或外部查询以自动更新。
- **仪表盘**是一种页面类型，其卡片随页面修订保存：基于视图聚合的指标和图表、任务列表、燃尽图、负载、编制概览、信号雷达、由例行职责刷新的 Agent 摘要卡，以及嵌入页面。卡片查询是只读的 Host 聚合，会重新检查查看者的访问权限。
- **命令面板**用 ⌘K 打开，用于跳转、创建、执行命令，以及在页面、任务、聊天、Session 和信息源条目中搜索。提问由一个只读的知识常驻 Agent 带引用回答，范围限于提问者的访问权限。
- **应用中心**管理 MCP 服务、webhook 规则、A2A Agent Card、信息源和消息连接器，并声明哪些常驻 Agent 可以使用每个连接。与外部项目工具的双向同步逐字段指定主数据方。

所有界面的文案都经过类型化语言字典和 `t`，通过 `verify-client-ui-i18n`，并为每个产品可见变更录制浏览器 GIF。

### 打包

Host 侧变更扩展 `workspace/space`、`workspace/project-graph` 和 `api/space-controller`，并增加实验包 `automations`、`space-chat`、`human-inbox` 和 `objectives`。客户端插件为 `client-ui-space-views`、`client-ui-resident`、`client-ui-home-inbox`、`client-ui-space-chat`、`client-ui-org`、`client-ui-goals-dashboards` 和 `client-ui-command-palette`。交付分四个客户端阶段：列表、看板和常驻 Agent 档案；首页、收件箱和命令面板；聊天、组织图、甘特、日历和负载；目标、仪表盘、自动化编辑器和表单。

常驻 Agent 档案通过组织配置中的实验性 `resident-profile-controller` 提供。控制器从经过身份验证的产品会话识别对应的人类主体，并在读取档案、线程或记忆事实前检查该主体对常驻 Agent 角色页面的当前访问权限。纠正事实和起草章程修订都需要写入权限。事实纠正仅限于该常驻 Agent 的事实，并记录经过身份验证的操作人。P1 将章程编辑持久保存为草案，P2 再将草案送入人类收件箱。

## 备选方案

**集成 ClickUp 而不是自建视图。** 通过 MCP 与 ClickUp 同步可以很快获得成熟界面，但常驻 Agent 的审批、记忆、预算和总线流量会位于执行这些规则的系统之外，并且每个动作都要穿过供应商 API。应用中心把外部工具保留为可选同步目标，Space 仍是记录所在。

**在页面之外另建任务模型。** 专用任务表会让列表查询更简单，但会重复 Space 页面已经拥有的修订、评论、授权和验收证据。带任务模式的数据库页复用了它们。

**在 `ui-space` 中硬编码视图组件。** 把所有视图放在一个包里起步更快，但会把无关视图的发布与审阅耦合在一起，并使 profile 无法省略重量级视图。按类型注册的渲染器让每个视图都可移除。

**分开的 Agent 负责人与人类负责人字段。** 分开的字段能让 Agent 特有行为显式化，但会迫使每条筛选、分组、负载和通知规则处理两种情况。`MemberRef` 只保留一套规则；自治和预算的差异留在常驻 Agent 的章程中。

## 验收标准

- 同一个列表以列表、看板、甘特、日历和负载视图展示相同任务；在任一视图中的编辑无需重新加载即出现在其他视图中。
- 从看板分配给常驻 Agent 的任务在执行前等待确认；要求常驻 Agent 行动的自动化会产生一条准入账本记录。
- 收件箱审批显示触发、分诊理由、召回的事实和输出差异，批准或驳回都写入审计日志。
- 圈子内的总线交接以卡片出现在该圈子的频道中，从卡片改派会同时改变总线线程和任务负责人。
- 绑定到视图聚合的关键结果在匹配记录变化时更新。
- 看板和甘特视图在基准测试的 2,000 条记录下保持流畅。
- 每个新客户端插件都通过 `verify-client-ui-i18n`，每个产品可见变更都有录制的 GIF。

## 风险

- 界面范围很大。视图类型和界面作为独立插件分四个阶段交付，每个阶段只交付其验收标准需要的视图。
- 聊天可能重复总线流量，并让人混淆哪条记录是权威的。总线始终是来源，频道是只通过总线操作写回的投影。
- Agent 撰写的仪表盘卡片和字段可能显得权威。每一项都显示作者、生成时间和来源。
- 与外部工具的双向同步可能产生冲突编辑。逐字段的主数据方和冲突记录让结果明确；同步保持可选。
