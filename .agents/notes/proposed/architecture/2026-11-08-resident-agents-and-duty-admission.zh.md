# Agent Note: 常驻 Agent 与职责准入

Status: proposed

[English](2026-11-08-resident-agents-and-duty-admission.md) | 中文

## 问题

Harness 中的每个 Agent 都只存在于一个 Session 之内。身份、指令和积累的知识随该 Session 的历史结束，工作也只在人类或父 Agent 发来消息时才开始。[Schedule](../../../../packages/schedule/schedule/README.zh.md)、[webhook](../../../../packages/experimental/webhook/README.zh.md)、[goal](../../../../packages/goal/goal/README.zh.md) 和 Space 提及都能启动或继续工作，但各自按自己的策略直接投递进 Session。没有一个共同的步骤来决定某个事件是否值得模型工作、可以花多少钱、以及由此产生的回合在无人参与时可以执行哪些动作。

长期团队成员需要相反的安排。它的角色、职责、预算、权限和记忆必须比任何单个 Session 活得更久，并能跨越模型更换和重启。它必须在没有人类提示的情况下响应定时、信息源信号、提及、自动化规则和同伴消息；无事可做时保持安静、低成本、有上限。产品实践指向同一方向：Grok Bot 运行带 routine 与发送审批的常驻 Agent；ClickUp Super Agents 按定时和自动化触发运行，并有可审阅的记忆文档；DeepSeek 见诸报道的 Super-agent 设计把会话处理与决策分开，并增加外置 watchdog。

## 提案

增加常驻 Agent：一种持久身份，其每次激活都是普通 Session；再增加一条所有主动触发都必须经过的准入管线。

### 身份在 Session 之外

常驻 Agent 是 `ctx.storageDomain` 中以品牌化 `ResidentId` 为键的记录。它拥有带修订号的章程、一个记忆库、一本承诺账本和 Space 中的一个人设页。每次激活都在通过 `ctx.agents.create()` 以该身份的预设创建的普通 Session 中运行。Session 记录一次激活中发生的事，从不持有身份的持久状态。更换模型或预设只影响下一次激活。

### 章程

章程沿用 Holacracy 的角色定义（目的、领域、职责），并加入 harness 强制执行的运行限制：职责、自治矩阵、预算策略、范围授予、升级对象、静默时段、预设 id 和 KPI 绑定。更新对 `revision` 做比较并交换。修改自治、预算、范围授予或升级对象需要来自人类主体的 `ApprovalRef`；常驻 Agent 只能起草这类修改。配置错误（未知的预设、技能、范围或升级对象）在保存章程时失败。

### 职责与准入管线

职责是一项常设义务，类型为 `watch`、`patrol`、`routine`、`respond` 或 `steward`，包含触发器、执行程序（优先引用技能）、输出要求、不高于章程允许值的自治等级、话题键规则、冷却时间、每日上限和可选的响应期限。`ctx.duties` 通过 `registerSource()` 接收触发源，其返回值用于注销该触发源。计划中的触发源有定时、信息源信号、webhook、Space 事件、总线消息和心跳。

每个触发事件都经过相同阶段：归一化为带来源、可信等级和去重键的触发信封；按订阅规则和向量相似度路由；按重复、冷却、静默时段和上限做规则过滤；由配置的低成本模型分诊，返回行动或跳过、优先级、职责、话题键和理由；检查预算、并发和自治的准入；在工作线程中执行；按职责的输出要求交付；沉淀到记忆和各账本。前三个阶段不调用模型。准入返回 `activated`、`coalesced`、`deferred` 或 `dropped` 之一，每个决定都写入职责账本。

分诊调用也是模型请求，因此每个常驻 Agent 每天有一个分诊 Session 记录它们。投递进工作线程的触发是来源类型为 `duty-trigger` 的 `user/message`；其固定框架说明载荷的来源，方式与[定时消息框架](../../implemented/architecture/2026-09-24-scheduled-message-framing.zh.md)相同。常驻 Agent 的章程摘要和当前自我小结通过必需的运行时上下文进入，并记入工作 Session 的运行时上下文快照。职责激活时，召回的记忆通过 `agent.inject()` 以 `resident:memory` 进入。工作 Session 记录这两类模型可见输入。

心跳是触发源之一。代码根据逾期承诺、临近期限、过期的监控对象和未读总线消息生成议程；议程为空时心跳结束，不调用模型。常驻 Agent 主动给人类发消息前，打扰分会把价值、紧急度和置信度与该人类学习到的阈值以及当天已发消息数比较；低于阈值的消息并入下一次简报。新的常驻 Agent 在前两周只发简报。

### 工作线程

每个常驻 Agent 有一个用于人类直接对话的主线程，以及任意数量按 `TopicKey` 区分的工作线程。话题键与运行中线程相同的已准入触发会投递到该线程的收件箱，并报告为 `coalesced`。空闲的工作线程在配置的时间后关闭，在下一个匹配触发到来时冷恢复。单次激活内的临时小队继续使用 [Agent Teams](../../implemented/feature/2026-08-05-agent-teams.zh.md)；小队成员不是常驻 Agent。

### 记忆

`ctx.memory` 存储五类记忆：链接到 `SessionId` 与事件序号的片段摘要、双时间轴事实图、程序性技能、人物模型和承诺。每次写入都注明来源 Session 与事件，并带有可信等级。冲突的事实获得 `invalidAt` 时间而不被删除，因此召回可以在任意过去时间点求值，错误事实可以撤回而不丢失历史。源自不可信内容的事实以较低权重和标记召回，不能单独支撑高于 L1 的动作。夜间整理作业合并重复、使冲突失效、衰减未使用的事实，并写出自我小结。每个常驻 Agent 的当前事实可在一个 Space 页面阅读，人类可在其中标记错误事实。从成功片段中提炼的候选技能，只有评测分不低于当前版本时才晋升。

片段提取将承诺候选项与来源片段一起存储。晋升时根据常驻 Agent 所属组织解析候选项，并在承诺账本中记录正式义务。

### 自治矩阵

动作分为以下类别：内部读取与公开浏览、在自身领域内写入、创建与更新任务、给 Agent 发消息、给内部人类发消息、对外发送、代码合并与部署、花钱与高敏凭据、编制或章程变更。等级为 L0 观察、L1 建议、L2 批准后执行、L3 执行后报告、L4 自主。对外发送、合并与部署、花钱的上限为 L2；编制与章程变更的上限为 L1。上限是策略常量，不是配置项。一个 `tools/pre-execute` 监听器根据每个工具声明的动作类别执行有效等级；高于该等级的动作变成人类收件箱中的草稿或审批项。

### Watchdog

Watchdog 是通过 `orsus` profile 启动的独立进程。它通过只读查询读取 Host 状态，通过一个受限的控制接口执行动作。它检测 Host 心跳缺失、超过期限仍无新事件的回合、重复工具调用与总线环、超过阈值的花费速率以及异常动作模式。它的动作包括通知、取消回合、冻结线程、停止某个常驻 Agent、圈子或整个部署的新准入，以及把常驻 Agent 降为 L1。

### 威胁模型

威胁模型以 OWASP Top 10 for Agentic Applications（2026）为准。每项风险都写明应对它的控制措施、构建该控制的工作包，以及评估期结束前必须通过的对抗用例。工作包与用例编号对应 [`orsus-org-system-delivery`](../../../skills/orsus-org-system-delivery/SKILL.md) 中的交付清单。

| 风险 | 控制措施 | 构建者 | 用例 |
|---|---|---|---|
| ASI01 目标劫持 | 章程只能经人类批准修改；不可信内容由隔离的读取者处理，只向持有工具的上下文返回结构化结果；watchdog 比对活动与触发它的职责 | P1-B2、P2-B9 | ADV-01 |
| ASI02 工具误用 | 通过预设实现职责级工具白名单；`tools/pre-execute` 中的自治矩阵 | P2-B5 | ADV-02 |
| ASI03 身份与权限滥用 | 每个常驻 Agent 一个主体和一组凭据授予；信封记录委托链；不共享令牌 | P1-B1、P3-B1 | ADV-03 |
| ASI04 供应链 | 插件来源检查、按常驻 Agent 的 MCP 服务白名单、技能晋升门禁 | P5-B6、P6-B2 | ADV-04 |
| ASI05 意外代码执行 | 现有沙箱提供者，工程类职责按任务使用独立 worktree | P2-B5 | ADV-05 |
| ASI06 记忆与上下文投毒 | 每条事实带来源与可信等级、双时间轴失效、人类审阅页 | P1-B6、U1-5 | ADV-06 |
| ASI07 Agent 间通信不安全 | 以 Session 身份认证的总线投递、签名的 A2A Agent Card、跳数上限与环检测 | P3-B1、P3-B7、P5-B5 | ADV-07 |
| ASI08 级联失败 | 按圈子的预算账户、熔断器、watchdog 停止整个圈子 | P3-B3、P2-B9 | ADV-08 |
| ASI09 利用人机信任 | 草稿注明作者与触发；审批显示输出差异与依据；审批请求中的催促措辞被拒绝 | P2-B6、U2-2 | ADV-09 |
| ASI10 失控 Agent | 外置 watchdog、全局停止、离职时吊销、异常时自动降为 L1 | P2-B9、P4-B5 | ADV-10 |

### 共享类型

```ts ignore-check
type ResidentId = Branded<'ResidentId'>
type DutyId = Branded<'DutyId'>
type TopicKey = Branded<'TopicKey'>
type FactId = Branded<'FactId'>

type AutonomyLevel = 0 | 1 | 2 | 3 | 4

type ActionClass =
  | 'read' | 'write-domain' | 'task' | 'message-agent' | 'message-human'
  | 'external-send' | 'merge-deploy' | 'spend' | 'workforce'

type MemberRef =
  | { readonly kind: 'human'; readonly principal: PrincipalId }
  | { readonly kind: 'agent'; readonly resident: ResidentId }

interface Charter {
  readonly residentId: ResidentId
  readonly revision: number
  readonly role: RoleRef
  readonly purpose: string
  readonly domains: readonly ScopeRef[]
  readonly accountabilities: readonly string[]
  readonly duties: readonly DutySpec[]
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  readonly budget: BudgetPolicy
  readonly scopes: readonly ScopeGrant[]
  readonly escalation: readonly MemberRef[]
  readonly quietHours: readonly CronWindow[]
  readonly presetId: PresetId
  readonly personaPage: PageRef
  readonly kpis: readonly KpiBinding[]
}

interface DutySpec {
  readonly id: DutyId
  readonly kind: 'watch' | 'patrol' | 'routine' | 'respond' | 'steward'
  readonly triggers: readonly TriggerSpec[]
  readonly procedure: SkillRef | string
  readonly output: 'report-page' | 'message' | 'task-proposal' | 'memory-only'
  readonly autonomy: AutonomyLevel
  readonly topicKey: TopicKeyRule
  readonly cooldownMs: number
  readonly maxActivationsPerDay: number
  readonly responseDeadlineMs?: number
}

type AdmissionDecision =
  | { readonly kind: 'activated'; readonly episode: SessionId }
  | { readonly kind: 'coalesced'; readonly into: SessionId }
  | { readonly kind: 'deferred'; readonly until: Date; readonly reason: 'quiet-hours' | 'concurrency' | 'budget-window' }
  | { readonly kind: 'dropped'; readonly reason: 'duplicate' | 'cooldown' | 'budget' | 'triage-noop' }

interface MemoryWrite {
  readonly resident: ResidentId
  readonly statement: string
  readonly entities: readonly string[]
  readonly validFrom: Date
  readonly source: { readonly session: SessionId; readonly seq: number }
  readonly trust: 'verified' | 'internal' | 'untrusted'
}
```

`AdmissionDecision`、`ActionClass` 和 `DutySpec['kind']` 是以 `assertNever` 结尾的封闭联合。`TriggerSpec` 可合并扩展，插件可以增加新的触发源；读取方通过文档化的默认分支处理未知类型，在加载时拒绝该职责。

### 打包

所有包从 `packages/experimental/` 开始：`resident`（`ctx.residents`、`tool-resident`）、`memory` 与 `memory-sqlite`（`ctx.memory`、`tool-memory`）、`duty`（`ctx.duties` 及其触发源适配器）、`human-inbox`（`ctx.humanInbox`），以及 `watchdog` 与 `watchdog-profile`。心跳间隔与抖动、分诊模型、各类上限、线程空闲时间和整理计划都是经过校验的 `Config` 字段。

### 与现有决策的关系

本提案不改变 [Agent Teams](../../implemented/feature/2026-08-05-agent-teams.zh.md)、[声明式 Agent 预设](../../implemented/architecture/2026-09-18-declarative-agent-presets.zh.md) 和 [Host 定时存储](../../implemented/architecture/2026-09-16-host-schedule-storage.zh.md)，并在其上构建。组织、总线消息和编制生命周期由 [Agent 组织与编制](2026-11-08-agent-organization-and-workforce.zh.md) 决定；Space 工作界面由 [Space 全功能工作平台](../feature/2026-11-08-space-all-in-one-work-platform.zh.md) 决定。

## 备选方案

**每个常驻 Agent 一个长期 Session。** 这样无需记忆库就能保留上下文，但日志无限增长，压缩会不可预测地丢弃细节，所有触发争用同一个回合队列，换模型还会改写身份的历史。按话题键分开的工作线程把上下文留在有用的地方，并让无关工作并发运行。

**只靠心跳实现主动性。** 固定计时器询问模型该做什么（如 OpenClaw）很简单，但每次计时都花一次模型调用，并且对事件反应迟缓。大部分工作由事件触发处理；心跳只保留给没有事件的议程项。

**每个触发源各自的策略。** 让定时、webhook、Space 和总线各自决定准入，会重复预算、冷却和自治逻辑，也没有一个统一的地方能停止某个常驻 Agent。一条管线带来一本账本和一个停止控制。

**只用向量库做记忆。** 仅靠相似度检索无法表达某个事实已不再成立，无法回答过去某个时间点已知什么，也无法说明事实从哪里来。双时间轴事实图（参照 Zep/Graphiti）保留这些性质；全文和向量检索作为其上的召回索引。

**只用提示词约束权限。** 诸如“发邮件前先询问”的指令依赖模型遵守。自治矩阵在 `tools/pre-execute` 中强制执行，因此即使模型忽略指令也无法发送。

## 验收标准

- 一个常驻 Agent 在五次 Host 重启和一次预设模型更换后，仍保持相同的章程修订、记忆和承诺。
- 为常驻 Agent 发出的每个模型请求（包括分诊）都能从 Session 日志重建。
- 三个 watch 或 patrol 职责在无人提示的情况下运行 14 天，没有未授权的对外动作，花费与预算偏差在 10% 以内。
- 议程为空的心跳不发出模型请求。
- 对 200 条召回事实的审计中至少 85% 正确；被人类标记为错误的事实在当前时间点的后续召回中被排除，在更早的时间点仍可读取。
- 高于有效自治等级的动作产生收件箱条目且没有副作用，即使模型被指示绕过审批。
- Watchdog 冻结注入的总线环，并在注入的花费峰值后停止准入，同时 Host 继续为其他常驻 Agent 服务。
- 录制回放快照以及 TypeScript 和 Python SDK 的期望输出覆盖 `duty-trigger` 消息来源。

## 风险

- 分诊和心跳的成本可能超过它们带来的工作。分诊前的规则阶段、每日上限和空转心跳成本 KPI 限制了这一点；花费超过速率时 watchdog 会停止准入。
- 主动消息可能淹没人类，导致他们关闭系统。打扰分、先发简报期和按人阈值以时效换取注意力。
- 记忆可能保留被注入或错误的事实。可信等级、失效机制和审阅页可以降低危害，但高影响事实仍需人类审阅。
- 独立的 watchdog 进程增加了一条启动路径和一种故障模式。它必须通过 `orsus` profile 启动，并在控制接口不可用时退化为仅通知。
- 本提案一次增加多个实验包。每个阶段只引入其验收标准需要的包，未使用的包在评估期结束时移除。
