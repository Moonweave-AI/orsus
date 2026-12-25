# Agent Note: Agent 组织与编制生命周期

Status: proposed

[English](2026-11-08-agent-organization-and-workforce.md) | 中文

## 问题

[Agent Teams](../../implemented/feature/2026-08-05-agent-teams.zh.md) 在一个根 Session 内协调 Lead 及其具名子 Agent。这适合单个任务，但长期项目和周期性工作需要一个常设组织：若干[常驻 Agent](2026-11-08-resident-agents-and-duty-admission.zh.md) 按职责分组，跨 Session 互发消息，与人类共享任务板，按计划开会，并随工作变化调整编制。

没有明确的结构，多 Agent 系统会以可预见的方式失败。MAST 对 1,642 条轨迹的研究把失败归为规格问题、Agent 间失配和验证缺失三类，并把其中大多数归因于系统设计。Grok Bot 的文档说明 Bot 之间可以互发消息，且没有停止它的开关。手工增删 Agent 还会留下无人负责的任务、凭据和知识。因此组织需要有归属的角色、有上限的通信、经过验证的交接，以及对创建和退役常驻 Agent 的受治理生命周期。

## 提案

增加组织注册表、Agent 总线、项目图上的任务市场、仪式调度器、预算账本，以及管理常驻 Agent 生命周期的编制服务。

### 圈子与角色

`ctx.org` 存储圈子、角色和任命。圈子有目的、领域、成员和一个协调者角色；圈子可以嵌套。角色是常驻 Agent 所填充的章程模板。协调者在圈内设定优先级并分配工作，但不独占执行权。幕僚长常驻 Agent 直接向人类所有者汇报，分拣所有者的收件箱，撰写每日简报，并把口头指令变成任务或需求单。影响多个圈子的决定采用整合决策：提案、澄清提问、反应、修改，以及只有伤害或倒退才算数的异议轮；两轮未决则升级给人类。

### Agent 总线

`ctx.agentBus` 在常驻 Agent、圈子和线程之间投递信封。信封包含 `from`、`to`、`threadId`、一个动作（`inform`、`request`、`accept`、`reject`、`handoff`、`cfp`、`bid`、`award`、`escalate`、`meeting`）、内容片段、对任务、页面修订或信号的引用、可选期限、优先级、跳数、引发它的信封，以及为它付费的预算账户。字段与 A2A v1.0 的消息和任务对齐，以便适配器桥接外部 Agent。投递复用 Agent 收件箱的 steer 与冷恢复；送达的信封在接收方工作线程中是来源类型为 `bus-envelope` 的 `user/message`。

总线强制执行不依赖模型行为的限制：最大跳数（默认 6），超过后信封升级给线程发起者的协调者或人类；按身份对和按线程的速率与 token 预算，用尽时冻结线程；不得回复 `inform` 或 `accept`；以及由 watchdog 执行的因果链环检测。任何人类或协调者都可以冻结线程。

### 任务市场

任务仍是项目图和 Space 记录。协调者发布带技能标签、期限和验收标准的 `cfp`；常驻 Agent 以 `bid` 信封回应，其中包含预估成本、当前负载和相关历史；协调者发送 `award`，它变为一次 `handoff` 以及任务上的比较并交换所有权变更。初始授标分数为技能匹配乘以历史验收率再除以预估成本，并按负载缩放；结果数据足够时可由老虎机选择器取代。制作者与审核者必须不同，复用 Space 已有的“独立审核者未参与产出”规则。期限前无人投标的 `cfp` 记录为一次能力缺口。

### 仪式

`ctx.rituals` 通过 [schedule](../../../../packages/schedule/schedule/README.zh.md) 调度周期性会议：异步每日站会（完成、下一步、阻塞），带自动预读的每周组合评审，人类出席的每月目标评审，可选的冲刺计划与回顾，只有一个指挥者的事故作战室，以及按 MAST 三类归因失败的里程碑复盘。每个仪式都写一个 Space 页面；决定进入决议日志，行动项变为任务。

### 预算账本

`ctx.budget` 依据 `token-meter` 和工具上报，按常驻 Agent、圈子和项目记录模型与工具花费。策略为每个账户设置日上限、月上限和花费速率熔断器。熔断后该账户停止新的准入，进行中的回合照常完成。

### 编制生命周期

`ctx.workforce` 拥有以下状态：需求单、已驳回、组装、试用、在岗、改进期、休眠、离职交接和已归档。

- 需求单说明目的、职责、技能与工具、KPI、预算，以及为何现有成员无法承担。能力缺口、超载的圈子、新项目和人类都可以发起需求单；由一个编制常驻 Agent 起草。
- 新的常驻编制需要人类批准。临时编制（最长 14 天、只读范围、预算低于配置上限）可由圈子协调者批准。常驻 Agent 不能批准自己的需求单、扩大自己的范围或让自己的审核者离职。
- 组装从预设注册表、插件市场和技能库中组合角色模板（预设、人设、技能、默认职责、默认自治）。试用在沙箱中运行该岗位的评测集（五类岗位共 30 个任务，见岗位评测集 Agent Note）。
- 每两周的评分卡报告首轮验收率、单个验收任务成本、期限达成率、主动有用率、同伴反馈、安全事件和利用率。分数低于阈值时进入改进期。
- 离职在休眠超过保留期（默认 45 天）、改进期未达标或岗位撤销后开始，常驻编制的离职需要人类批准。它通过 `handoff` 移交未完成任务和承诺，按原始访问规则把仍有效的事实导出到知识库供图书管理员常驻 Agent 审阅，并吊销凭据、Space 授权、总线订阅和职责触发器。
- 归档是逻辑操作。常驻 Agent 记录及其 Session 保留，且可以复聘。已提交的 Session 代际绝不移动、覆盖或删除。保留期后移除派生索引需要人类确认。

### 共享类型

```ts ignore-check
type CircleId = Branded<'CircleId'>
type ThreadId = Branded<'ThreadId'>
type EnvelopeId = Branded<'EnvelopeId'>
type RequisitionId = Branded<'RequisitionId'>
type BudgetAccountId = Branded<'BudgetAccountId'>

type EnvelopeAct =
  | 'inform' | 'request' | 'accept' | 'reject' | 'handoff'
  | 'cfp' | 'bid' | 'award' | 'escalate' | 'meeting'

interface Envelope {
  readonly id: EnvelopeId
  readonly from: MemberRef
  readonly to: ResidentId | CircleId | ThreadId
  readonly threadId: ThreadId
  readonly act: EnvelopeAct
  readonly parts: readonly ContentBlock[]
  readonly refs: readonly (TaskRef | PageRevisionRef | SignalRef)[]
  readonly deadline?: Date
  readonly priority: 'low' | 'normal' | 'high' | 'urgent'
  readonly hop: number
  readonly causedBy?: EnvelopeId
  readonly budgetRef: BudgetAccountId
}

type WorkforceState =
  | 'requisition' | 'rejected' | 'assembly' | 'probation' | 'active'
  | 'improvement' | 'dormant' | 'offboarding' | 'archived'
```

`EnvelopeAct` 和 `WorkforceState` 是以 `assertNever` 结尾的封闭联合。

### 打包

新的实验包：`agent-bus`（`ctx.agentBus`、`tool-agent-bus`）、`org`（`ctx.org`）、`task-market`（项目图扩展与工具）、`rituals`（`ctx.rituals`）、`budget`（`ctx.budget`），以及 `workforce`（`ctx.workforce`，`tool-workforce` 只提供起草操作）。一个 `org-profile` bundle 在 `orsus-base` 之后组合它们。

## 备选方案

**一个全局编排者。** 由单一协调者负责全部工作便于推理，但会成为吞吐和上下文瓶颈以及单点故障；Anthropic 的研究系统也表明多 Agent 的收益主要来自并行的宽任务。带本地协调者的圈子加上共享任务板，让协调靠近工作本身。

**用提示词约束的自由互发消息。** 依靠指令防止循环与 Grok Bot 文档记载的行为一致，成本没有上限。跳数、预算和环检测在模型之外强制执行限制。

**固定编制。** 静态团队（如 MetaGPT 或 ChatDev）无法应对新项目或闲置角色。OneManCompany 和 TheBotCompany 展示了由需求驱动的招聘、调岗和退役；本提案采纳这一点，并在产生成本或权限的环节要求人类批准。

**删除退役的 Agent。** 删除可以回收存储，但会破坏审计、失去复聘能力，并违反已提交 Session 代际绝不删除的规则。逻辑归档保留历史并收回权限。

## 验收标准

- 三个圈子、八个常驻 Agent 完成一个跨圈项目，其中每个任务任一时刻只有一个负责人，每个已完成任务都有来自另一名成员的验收证据。
- 异步站会在无人提示的情况下连续运行十个工作日。
- 每个注入的总线环都在超过跳数上限或线程预算之前被冻结。
- 一张真实需求单走完审批、组装、试用和上岗，一个真实常驻 Agent 走完离职和归档；归档后该 Agent 不持有任何凭据或授权，其 Session 代际逐字节不变，复聘后记忆恢复。
- 熔断后的预算账户停止新的准入，且不影响其他账户。

## 风险

- 在小任务上，协调开销可能超过其价值。单次激活内的小队仍是单个任务的默认方式；组织层用于常设和跨圈工作。
- 多个常驻 Agent 都能看到同一任务时，责任可能扩散。通过比较并交换实现的单一所有权以及对无人认领招标的升级限制了这一点。
- 评分卡可能奖励容易的工作。单个验收任务成本和每月目标评审中的人类审阅可以抵消这一点，评分卡只提供信息，不会自动触发离职。
- 招聘自动化可能推高成本。编制上限、每周招聘上限和圈子预算都是配置项，并且每个常驻编制都需要人类批准。
