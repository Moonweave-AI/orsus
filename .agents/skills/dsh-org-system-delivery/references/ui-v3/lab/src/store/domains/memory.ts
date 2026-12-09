/**
 * Memory Studio domain store (prototype mirroring `packages/experimental/client-ui-knowledge/src/types.ts`).
 * Models five-layer Sovereign Scopes (global/space/project/agent/session), Hindsight ontology
 * (mental models, facts, preferences, procedures, observations, typed entities), Supermemory source
 * documents/sessions, Zep bi-temporal edges & version lineage, OpenMemory pause/archive/batch
 * controls, governance conflicts, sleep-time consolidation, and RRF+MMR+PPR Ask & Recall trace.
 */
import { store } from '../core.ts'
import { RemoteError, type Id, type Loc, type State, type Text } from '../types.ts'

const L = (en: string, zh: string): Loc => ({ en, zh })
const now = (): number => Date.now()
const H = 3_600_000
const D = 24 * H
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const s = (): State => store.state
const spaceId = (): Id => s().currentSpaceId ?? 'sp-moonloom'
const SPACE = 'sp-moonloom'
const SANDBOX = 'sp-sandbox'

export type MemoryLayer = 'global' | 'space' | 'project' | 'agent' | 'session'
export type MemoryKind = 'mental-model' | 'fact' | 'preference' | 'procedure' | 'episode'
export type MemoryTrust = 'verified' | 'internal' | 'untrusted'
export type MemorySourceKind = 'page' | 'session' | 'channel' | 'project' | 'manual'
export type MemoryEntityType = 'person' | 'agent' | 'project' | 'system' | 'concept'
export type MemoryRelationKind = 'semantic' | 'causal' | 'temporal' | 'source'

export interface MemoryRecord {
  id: Id
  spaceId: Id
  title: Text
  statement: Text
  kind: MemoryKind
  layer: MemoryLayer
  scopeId: string
  agentId?: Id | undefined
  projectId?: Id | undefined
  entityIds: Id[]
  subjectEntityId?: Id | undefined
  predicate?: Text | undefined
  trust: MemoryTrust
  confidence: number
  pinned: boolean
  paused: boolean
  pausedAt?: number | undefined
  accessCount: number
  tokenCount: number
  validFrom: number
  invalidAt?: number | undefined
  archivedAt?: number | undefined
  supersedesId?: Id | undefined
  supersededById?: Id | undefined
  sourceKind: MemorySourceKind
  sourceId: Id
  sourceTitle: Text
  sourceRoute?: string | undefined
  sourceSeq?: number | undefined
  version: number
  createdAt: number
  updatedAt: number
}

export interface MemoryEntity {
  id: Id
  spaceId: Id
  name: Text
  entityType: MemoryEntityType
  communityId: Id
  summary: Text
  mentionCount: number
  linkedRefId?: Id | undefined
  linkedRoute?: string | undefined
  updatedAt: number
}

export interface MemoryCommunity {
  id: Id
  spaceId: Id
  label: Text
  summary: Text
  colorSlot: 'indigo' | 'teal' | 'violet' | 'amber'
}

export interface MemoryEdge {
  id: Id
  spaceId: Id
  /** Canonical graph node id: `ent:*`, `mem:*`, or `src:*`. */
  sourceId: string
  targetId: string
  relation: Text
  relationKind: MemoryRelationKind
  factId?: Id | undefined
  weight: number
  validFrom: number
  invalidAt?: number | undefined
  supersededByEdgeId?: Id | undefined
}

export interface MemorySourceDoc {
  id: Id
  spaceId: Id
  kind: MemorySourceKind
  title: Text
  subtitle: Text
  targetRoute: string
  ingestedAt: number
}

export interface MemoryConflict {
  id: Id
  spaceId: Id
  entityId: Id
  predicate: Text
  existingFactId: Id
  candidateFactId: Id
  reason: Text
  status: 'pending' | 'resolved'
  createdAt: number
}

export interface MemoryConsolidationRun {
  id: Id
  spaceId: Id
  at: number
  promoted: number
  merged: number
  invalidated: number
  summary: Text
}

export interface MemoryScoreItem {
  factId: Id
  ppr: number
  vector: number
  fts: number
  recency: number
  total: number
  packed: boolean
}

export interface MemoryAskTurn {
  id: Id
  query: string
  answer: Text
  citedFactIds: Id[]
  activatedNodeIds: string[]
  pprPaths: { nodeIds: string[]; score: number }[]
  scoreBreakdown: MemoryScoreItem[]
  tokenUsed: number
  tokenBudget: number
  durationMs: number
  createdAt: number
}

export interface MemState {
  communities: MemoryCommunity[]
  entities: MemoryEntity[]
  sources: MemorySourceDoc[]
  memories: MemoryRecord[]
  edges: MemoryEdge[]
  conflicts: MemoryConflict[]
  consolidations: MemoryConsolidationRun[]
  tokenBudget: number
}

function textPlain(t: Text): string {
  return typeof t === 'string' ? t : `${t.en} ${t.zh}`
}

function estimateTokens(t: Text): number {
  const s = typeof t === 'string' ? t : t.en
  return Math.max(12, Math.ceil(s.length / 4))
}

export function seedMemoryState(t0 = now()): MemState {
  const agoH = (h: number): number => t0 - h * H
  const agoD = (d: number): number => t0 - d * D

  const communities: MemoryCommunity[] = [
    {
      id: 'comm-arch',
      spaceId: SPACE,
      label: L('Atlas 2.0 Architecture', 'Atlas 2.0 架构与运行时'),
      summary: L('Core runtime decisions, SQLite bi-temporal storage, sandbox isolation, and zero-downtime upgrade invariants.', '核心运行时决策、SQLite 双时态存储、沙箱读隔离与零停机升级不变量。'),
      colorSlot: 'indigo',
    },
    {
      id: 'comm-ux',
      spaceId: SPACE,
      label: L('Design Language & UX', '设计语言与交互准则'),
      summary: L('Monochrome-first craft, restrained accent usage, list-atlas dual projection, and brand voice principles.', '黑白灰极简克制审美、单一低饱和主题色、列表与星图双投影联动及品牌语气规范。'),
      colorSlot: 'violet',
    },
    {
      id: 'comm-ops',
      spaceId: SPACE,
      label: L('Release & Multi-Agent Ops', '发布流水线与智能体协作'),
      summary: L('Release candidate gates, rollback thresholds, approval budgets, and Warp / Spindle / Bobbin operational playbooks.', '发布候选版门禁、回滚阈值、审批预算以及 Warp、纱锭、线轴的协作手册。'),
      colorSlot: 'teal',
    },
    {
      id: 'comm-growth',
      spaceId: SPACE,
      label: L('Customer & Market Insights', '企业客户与增长洞察'),
      summary: L('Enterprise onboarding blockers, SAML SSO demand, usage-based billing migration, and Northwind pilot learnings.', '企业管理员引导阻塞、SAML SSO 强需求、按量计费迁移与 Northwind 试点反馈。'),
      colorSlot: 'amber',
    },
    {
      id: 'comm-sbx',
      spaceId: SANDBOX,
      label: L('Personal Research Notes', '个人实验与研究笔记'),
      summary: L('Personal prototypes, model evaluation notes, and local workflow preferences.', '个人原型试验、模型评测笔记与本地工作流偏好。'),
      colorSlot: 'indigo',
    },
  ]

  const entities: MemoryEntity[] = [
    // Systems & projects
    { id: 'ent-atlas', spaceId: SPACE, name: L('Atlas 2.0', 'Atlas 2.0'), entityType: 'project', communityId: 'comm-arch', summary: L('Flagship release combining zero-downtime migration, SAML SSO, and bi-temporal agent memory across all Moonloom customers.', '面向全部客户的核心 2.0 大版本，整合零停机升级、SAML 单点登录与双时态智能体记忆体系。'), mentionCount: 14, linkedRefId: 'p-atlas', linkedRoute: '/work?project=p-atlas', updatedAt: agoH(1) },
    { id: 'ent-sandbox', spaceId: SPACE, name: L('Seatbelt Sandbox', 'Seatbelt 沙箱隔离'), entityType: 'system', communityId: 'comm-arch', summary: L('Process confinement layer enforcing read-deny protection over credentials, `.env` vaults, and Harness home directories.', '进程约束层，对凭证文件、Harness 主目录与敏感密钥实施强制只读拒绝保护。'), mentionCount: 9, updatedAt: agoH(4) },
    { id: 'ent-sqlite', spaceId: SPACE, name: L('SQLite Bi-Temporal Store', 'SQLite 双时态存储'), entityType: 'system', communityId: 'comm-arch', summary: L('WAL-backed local persistence tracking valid-time (`validFrom`/`invalidAt`) and transaction-time supersession chains.', '基于 WAL 的本地持久化引擎，同时追踪世界有效时间与系统记录时间及版本替代链。'), mentionCount: 11, updatedAt: agoH(3) },
    { id: 'ent-hipporag', spaceId: SPACE, name: L('HippoRAG PPR', 'HippoRAG 图谱检索'), entityType: 'concept', communityId: 'comm-arch', summary: L('Hybrid RRF + MMR + Personalized PageRank retrieval traversing multi-hop entity connections within a strict token budget.', '融合 RRF、MMR 与个性化 PageRank 的多跳实体图谱检索，在严格 Token 预算内打包上下文。'), mentionCount: 8, updatedAt: agoH(6) },
    { id: 'ent-design', spaceId: SPACE, name: L('Design System v6', 'Design System v6'), entityType: 'concept', communityId: 'comm-ux', summary: L('Borderless flat-row studio grammar inspired by Linear, Raycast, and Supermemory with restrained typography and a single primary CTA.', '借鉴 Linear、Raycast 与 Supermemory 的无边框工作台语法，克制排版且每视图至多一个填充主按钮。'), mentionCount: 10, updatedAt: agoH(2) },
    { id: 'ent-brand', spaceId: SPACE, name: L('Brand Voice', '品牌语气规范'), entityType: 'concept', communityId: 'comm-ux', summary: L('Plain, warm, precise product copy: say "Atlas" rather than "the platform"; omit trailing periods on short Chinese notices.', '平实、温暖、精确的产品文案规范：称作“Atlas”而非“该平台”，两句以内中文提示不加句号。'), mentionCount: 6, linkedRoute: '/space/page/pg-brand', updatedAt: agoD(2) },
    { id: 'ent-release', spaceId: SPACE, name: L('Release Train', '发布列车与门禁'), entityType: 'system', communityId: 'comm-ops', summary: L('Automated nightly smoke suite, release candidate sign-off, and 10-minute >2% error-rate rollback protocol.', '每晚自动冒烟套件、RC 签字确认与“10 分钟错误率超 2% 即回滚”的标准应急流程。'), mentionCount: 10, linkedRoute: '/space/page/pg-runbook', updatedAt: agoH(2) },
    { id: 'ent-billing', spaceId: SPACE, name: L('Usage-Based Billing', '按量计费重构'), entityType: 'project', communityId: 'comm-growth', summary: L('Transition from seat pricing to metered usage with proration and Stripe payout reconciliation without breaking invoices.', '从按席位转向按量计费与按比例折算，同时确保 Stripe 结算对账与历史发票零中断。'), mentionCount: 8, linkedRefId: 'p-billing', linkedRoute: '/work?project=p-billing', updatedAt: agoH(5) },
    { id: 'ent-sso', spaceId: SPACE, name: L('SAML SSO', 'SAML 单点登录'), entityType: 'concept', communityId: 'comm-growth', summary: L('Top enterprise onboarding requirement cited in 7 of 12 customer interviews before admins invite colleagues.', '企业客户首要阻塞项，12 场访谈中有 7 场明确表示邀请同事前必须先配置 SSO。'), mentionCount: 12, linkedRoute: '/space/page/pg-research', updatedAt: agoH(8) },
    { id: 'ent-northwind', spaceId: SPACE, name: L('Northwind Pilot', 'Northwind 企业试点'), entityType: 'concept', communityId: 'comm-growth', summary: L('Design-partner enterprise customer testing Atlas 2.0 SSO, usage invoicing, and multi-agent triage workflows.', '企业设计合作伙伴，正在联合验证 Atlas 2.0 SSO、按量计费账单与多智能体工单分诊。'), mentionCount: 7, updatedAt: agoH(3) },
    // Agents
    { id: 'ent-weft', spaceId: SPACE, name: L('Weft', '纬线'), entityType: 'agent', communityId: 'comm-growth', summary: L('Research analyst agent synthesizing onboarding interviews, competitor pricing, and morning intelligence briefs.', '研究分析师智能体，负责综合企业访谈、竞品定价矩阵与每日晨间简报。'), mentionCount: 11, linkedRefId: 'a-weft', linkedRoute: '/resident/a-weft', updatedAt: agoH(1) },
    { id: 'ent-warp', spaceId: SPACE, name: L('Warp', '经线'), entityType: 'agent', communityId: 'comm-ops', summary: L('Release engineer agent owning nightly builds, flaky test fixes, and release/2.0-rc1 packaging.', '发布工程师智能体，负责每晚构建、稳定性修复与 release/2.0-rc1 出包。'), mentionCount: 9, linkedRefId: 'a-warp', linkedRoute: '/resident/a-warp', updatedAt: agoH(2) },
    { id: 'ent-spindle', spaceId: SPACE, name: L('Spindle', '纱锭'), entityType: 'agent', communityId: 'comm-ux', summary: L('Content writer agent drafting release notes and launch calendars; currently transitioning duties to Priya.', '内容写手智能体，负责发布说明与上线日历；当前正在将部分职责交接给普丽娅。'), mentionCount: 6, linkedRefId: 'a-spindle', linkedRoute: '/resident/a-spindle', updatedAt: agoH(5) },
    { id: 'ent-bobbin', spaceId: SPACE, name: L('Bobbin', '线轴'), entityType: 'agent', communityId: 'comm-ops', summary: L('Finance analyst agent reconciling Stripe payouts, Q4 cash runway forecasts, and $200+ expense policy escalations.', '财务分析师智能体，负责 Stripe 结算对账、第四季度现金流预测与超 200 美元报销升级。'), mentionCount: 7, linkedRefId: 'a-bobbin', linkedRoute: '/resident/a-bobbin', updatedAt: agoH(9) },
    { id: 'ent-shuttle', spaceId: SPACE, name: L('Shuttle', '梭子'), entityType: 'agent', communityId: 'comm-ops', summary: L('Support triage agent on probation handling overnight tickets and escalating refunds above $200 to operations.', '试用期客服分诊智能体，负责夜间工单分类并将超 200 美元退款请求升级给运营。'), mentionCount: 6, linkedRefId: 'a-shuttle', linkedRoute: '/resident/a-shuttle', updatedAt: agoH(3) },
    // People
    { id: 'ent-lin', spaceId: SPACE, name: L('Lin Zhou', '林舟'), entityType: 'person', communityId: 'comm-arch', summary: L('Founder & product lead setting Atlas 2.0 direction, security non-negotiables, and final launch sign-off.', '创始人与产品负责人，制定 Atlas 2.0 战略方向、安全红线与最终发布签字。'), mentionCount: 9, linkedRefId: 'm-lin', linkedRoute: '/org', updatedAt: agoH(2) },
    { id: 'ent-mei', spaceId: SPACE, name: L('Mei Suo', '苏梅'), entityType: 'person', communityId: 'comm-ux', summary: L('Design lead owning Design System v6, invoice layout typography, and monochrome Studio craft.', '设计负责人，主导 Design System v6、发票版式排版与极简工作台视觉规范。'), mentionCount: 8, linkedRefId: 'm-mei', linkedRoute: '/org', updatedAt: agoH(4) },
    { id: 'ent-alex', spaceId: SPACE, name: L('Alex Chen', '陈亚历'), entityType: 'person', communityId: 'comm-arch', summary: L('Tech lead overseeing Atlas 2.0 architecture, SAML SSO rollout, and contractor access reviews.', '技术负责人，主导 Atlas 2.0 系统架构、SAML SSO 上线与外包权限审计。'), mentionCount: 10, linkedRefId: 'm-alex', linkedRoute: '/org', updatedAt: agoH(1) },
    // Sandbox space entities
    { id: 'ent-sbx-mem', spaceId: SANDBOX, name: L('Memory Studio Lab', 'Memory Studio 原型'), entityType: 'concept', communityId: 'comm-sbx', summary: L('Personal sandbox workspace for evaluating graph layouts and prompt retrieval traces.', '个人沙盒空间，用于验证图谱布局与检索追踪体验。'), mentionCount: 4, updatedAt: agoH(2) },
  ]

  const sources: MemorySourceDoc[] = [
    { id: 'src-pg-launch', spaceId: SPACE, kind: 'page', title: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'), subtitle: L('Space page · 4 blocks · Updated 6d ago', '空间文档 · 4 个块 · 6 天前更新'), targetRoute: '/space/page/pg-launch', ingestedAt: agoD(6) },
    { id: 'src-pg-research', spaceId: SPACE, kind: 'page', title: L('Onboarding interview notes', '引导访谈笔记'), subtitle: L('Space page · 12 enterprise admin interviews', '空间文档 · 12 场企业管理员访谈'), targetRoute: '/space/page/pg-research', ingestedAt: agoD(4) },
    { id: 'src-pg-brand', spaceId: SPACE, kind: 'page', title: L('Brand voice guide', '品牌语气指南'), subtitle: L('Space page · Voice rules & copy table', '空间文档 · 语气原则与用词对照'), targetRoute: '/space/page/pg-brand', ingestedAt: agoD(14) },
    { id: 'src-pg-runbook', spaceId: SPACE, kind: 'page', title: L('Rollback runbook', '回滚预案'), subtitle: L('Space page · Incident thresholds & steps', '空间文档 · 故障阈值与回滚步骤'), targetRoute: '/space/page/pg-runbook', ingestedAt: agoD(3) },
    { id: 'src-pg-policy', spaceId: SPACE, kind: 'page', title: L('Expense policy', '报销政策'), subtitle: L('Space page · Approval caps & escalation', '空间文档 · 审批上限与升级规则'), targetRoute: '/space/page/pg-policy', ingestedAt: agoD(12) },
    { id: 'src-s-1', spaceId: SPACE, kind: 'session', title: L('Why is the export test flaky?', '导出测试为什么不稳定？'), subtitle: L('Work session · ws-atlas · 3 tool calls', '工作会话 · ws-atlas · 3 次工具调用'), targetRoute: '/session/s-1', ingestedAt: agoH(5) },
    { id: 'src-s-4', spaceId: SPACE, kind: 'session', title: L('Plan the billing migration', '规划计费迁移'), subtitle: L('Work session · ws-atlas · Active', '工作会话 · ws-atlas · 运行中'), targetRoute: '/session/s-4', ingestedAt: agoH(1) },
    { id: 'src-ch-launch', spaceId: SPACE, kind: 'channel', title: L('#launch coordination', '#发布 频道协调'), subtitle: L('Channel · 5 participants · Atlas 2.0', '频道 · 5 位参与者 · Atlas 2.0'), targetRoute: '/chat/ch-launch', ingestedAt: agoH(2) },
    { id: 'src-sbx-1', spaceId: SANDBOX, kind: 'manual', title: L('Sandbox quick notes', '沙盒速记'), subtitle: L('Manual note · Personal sandbox', '手动记录 · 个人沙盒'), targetRoute: '/memory', ingestedAt: agoH(2) },
  ]

  const memories: MemoryRecord[] = [
    // --- Mental Models (Hindsight standing synthesized pages) ---
    {
      id: 'mem-mm-atlas',
      spaceId: SPACE,
      title: L('Atlas 2.0 release readiness mental model', 'Atlas 2.0 发布就绪度心理模型'),
      statement: L('Atlas 2.0 ships with zero-downtime SQLite WAL migration, SAML SSO for enterprise admins, and Seatbelt read-deny isolation; launch requires RC green checks and a verified rollback drill.', 'Atlas 2.0 以零停机 SQLite WAL 迁移、企业级 SAML SSO 与 Seatbelt 只读拒绝隔离为核心交付；上线前需完成 RC 全绿校验与回滚演练签字。'),
      kind: 'mental-model',
      layer: 'space',
      scopeId: SPACE,
      projectId: 'p-atlas',
      entityIds: ['ent-atlas', 'ent-sqlite', 'ent-sso', 'ent-sandbox', 'ent-release'],
      subjectEntityId: 'ent-atlas',
      predicate: L('launch readiness', '发布就绪度'),
      trust: 'verified',
      confidence: 0.97,
      pinned: true,
      paused: false,
      accessCount: 34,
      tokenCount: 54,
      validFrom: agoD(5),
      sourceKind: 'page',
      sourceId: 'src-pg-launch',
      sourceTitle: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'),
      sourceRoute: '/space/page/pg-launch',
      version: 2,
      createdAt: agoD(5),
      updatedAt: agoH(0.25),
    },
    {
      id: 'mem-mm-design',
      spaceId: SPACE,
      title: L('Minimal studio design grammar', '极简工作台视觉与交互心智模型'),
      statement: L('Prefer monochrome warm neutrals with a single restrained indigo accent, flat borderless list rows, at most one filled primary button per view, and unified List ⇄ Atlas dual projections sharing one Inspector.', '坚持黑白灰暖中性底色配单一低饱和主题色，采用无边框平铺列表、每视图至多一个填充主按钮，以及共享同一详情面板的列表 ⇄ 星图双投影架构。'),
      kind: 'mental-model',
      layer: 'global',
      scopeId: 'global:m-lin',
      entityIds: ['ent-design', 'ent-mei', 'ent-lin', 'ent-brand'],
      subjectEntityId: 'ent-design',
      predicate: L('visual system', '视觉体系'),
      trust: 'verified',
      confidence: 0.98,
      pinned: true,
      paused: false,
      accessCount: 28,
      tokenCount: 52,
      validFrom: agoD(4),
      supersedesId: 'mem-ux-v1',
      sourceKind: 'page',
      sourceId: 'src-pg-brand',
      sourceTitle: L('Brand voice guide', '品牌语气指南'),
      sourceRoute: '/space/page/pg-brand',
      version: 2,
      createdAt: agoD(4),
      updatedAt: agoH(0.6),
    },

    // --- Preferences ---
    {
      id: 'mem-pref-sources',
      spaceId: SPACE,
      title: L('Research & citation preference', '研究资料与引用偏好'),
      statement: L('Prefer recent primary documentation, peer-reviewed papers, and open-source implementations with exact file paths rather than second-hand blog summaries.', '优先参考近期一手官方文档、同行评审论文与可验证的开源实现源码，避免二手转述文章。'),
      kind: 'preference',
      layer: 'global',
      scopeId: 'global:m-lin',
      entityIds: ['ent-lin', 'ent-weft', 'ent-hipporag'],
      subjectEntityId: 'ent-lin',
      predicate: L('research standard', '研究偏好'),
      trust: 'verified',
      confidence: 0.95,
      pinned: true,
      paused: false,
      accessCount: 22,
      tokenCount: 34,
      validFrom: agoD(18),
      sourceKind: 'page',
      sourceId: 'src-pg-research',
      sourceTitle: L('Onboarding interview notes', '引导访谈笔记'),
      sourceRoute: '/space/page/pg-research',
      version: 1,
      createdAt: agoD(18),
      updatedAt: agoH(1.2),
    },
    {
      id: 'mem-pref-voice',
      spaceId: SPACE,
      title: L('Product naming & copy restraint', '产品命名与文案克制准则'),
      statement: L('Always write "Atlas" instead of "the platform"; keep Chinese UI notices under two sentences and omit the trailing period.', '对外与界面文案一律称作“Atlas”而非“该平台”；两句以内的中文提示语省略末尾句号。'),
      kind: 'preference',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-brand', 'ent-mei', 'ent-spindle'],
      subjectEntityId: 'ent-brand',
      predicate: L('copy rule', '文案规则'),
      trust: 'verified',
      confidence: 0.96,
      pinned: false,
      paused: false,
      accessCount: 19,
      tokenCount: 30,
      validFrom: agoD(14),
      sourceKind: 'page',
      sourceId: 'src-pg-brand',
      sourceTitle: L('Brand voice guide', '品牌语气指南'),
      sourceRoute: '/space/page/pg-brand',
      version: 1,
      createdAt: agoD(14),
      updatedAt: agoH(3),
    },
    {
      id: 'mem-pref-invoice',
      spaceId: SPACE,
      title: L('Invoice table right-alignment', '发票表格数字右对齐规范'),
      statement: L('Financial totals, proration deltas, and token counts always use tabular numerals aligned right with zero box borders around KPI strips.', '财务合计、按比例折算差额与 Token 计数必须使用等宽数字并右对齐，KPI 指标行不加外框。'),
      kind: 'preference',
      layer: 'project',
      scopeId: 'project:p-billing',
      projectId: 'p-billing',
      entityIds: ['ent-mei', 'ent-billing', 'ent-design'],
      subjectEntityId: 'ent-billing',
      predicate: L('invoice typography', '发票排版'),
      trust: 'verified',
      confidence: 0.92,
      pinned: false,
      paused: false,
      accessCount: 11,
      tokenCount: 28,
      validFrom: agoD(7),
      sourceKind: 'channel',
      sourceId: 'src-ch-launch',
      sourceTitle: L('#launch coordination', '#发布 频道协调'),
      sourceRoute: '/chat/ch-launch',
      version: 1,
      createdAt: agoD(7),
      updatedAt: agoH(8),
    },

    // --- Core Facts (with Bi-Temporal lineage chains) ---
    {
      id: 'mem-fact-sso',
      spaceId: SPACE,
      title: L('Enterprise SSO onboarding blocker', '企业客户 SAML SSO 前置阻塞'),
      statement: L('Seven of twelve enterprise admin interviews require SAML SSO configuration before inviting any team member to Atlas 2.0.', '十二场企业管理员访谈中有七场明确提出，在向团队成员发出邀请前必须先完成 Atlas 2.0 的 SAML SSO 配置。'),
      kind: 'fact',
      layer: 'project',
      scopeId: 'project:p-atlas',
      projectId: 'p-atlas',
      entityIds: ['ent-sso', 'ent-atlas', 'ent-weft', 'ent-northwind'],
      subjectEntityId: 'ent-sso',
      predicate: L('adoption demand', '采纳需求'),
      trust: 'verified',
      confidence: 0.96,
      pinned: true,
      paused: false,
      accessCount: 29,
      tokenCount: 32,
      validFrom: agoD(4),
      sourceKind: 'page',
      sourceId: 'src-pg-research',
      sourceTitle: L('Onboarding interview notes', '引导访谈笔记'),
      sourceRoute: '/space/page/pg-research',
      version: 1,
      createdAt: agoD(4),
      updatedAt: agoH(2),
    },
    {
      id: 'mem-fact-sqlite-v2',
      spaceId: SPACE,
      title: L('SQLite WAL event-sourced sync', 'SQLite WAL 事件溯源同步'),
      statement: L('Memory persistence uses SQLite WAL with monotonic bi-temporal invalidation (`validFrom`, `invalidAt`, `recordedAt`) and additive schema migrations.', '记忆持久化采用 SQLite WAL 与单调双时态失效模型（`validFrom`、`invalidAt`、`recordedAt`），并强制仅增量 Schema 迁移。'),
      kind: 'fact',
      layer: 'project',
      scopeId: 'project:p-atlas',
      projectId: 'p-atlas',
      entityIds: ['ent-sqlite', 'ent-atlas', 'ent-alex', 'ent-hipporag'],
      subjectEntityId: 'ent-sqlite',
      predicate: L('storage engine', '存储引擎'),
      trust: 'verified',
      confidence: 0.95,
      pinned: false,
      paused: false,
      accessCount: 17,
      tokenCount: 36,
      validFrom: agoD(6),
      supersedesId: 'mem-fact-sqlite-v1',
      sourceKind: 'page',
      sourceId: 'src-pg-launch',
      sourceTitle: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'),
      sourceRoute: '/space/page/pg-launch',
      version: 2,
      createdAt: agoD(6),
      updatedAt: agoH(4),
    },
    {
      id: 'mem-fact-sandbox-v2',
      spaceId: SPACE,
      title: L('Mandatory Seatbelt credential isolation', '强制 Seatbelt 凭证读隔离'),
      statement: L('All resident and ordinary agent shells deny reads on Harness-home `.credentials.yaml` and `~/.ssh` while permitting project working-directory `.env`.', '所有常驻与普通智能体 Shell 均拒绝读取 Harness 主目录 `.credentials.yaml` 与 `~/.ssh`，同时允许读取当前项目工作目录 `.env`。'),
      kind: 'fact',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-sandbox', 'ent-alex', 'ent-lin', 'ent-atlas'],
      subjectEntityId: 'ent-sandbox',
      predicate: L('read isolation policy', '读隔离策略'),
      trust: 'verified',
      confidence: 0.99,
      pinned: false,
      paused: false,
      accessCount: 24,
      tokenCount: 35,
      validFrom: agoD(3),
      supersedesId: 'mem-fact-sandbox-v1',
      sourceKind: 'page',
      sourceId: 'src-pg-launch',
      sourceTitle: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'),
      sourceRoute: '/space/page/pg-launch',
      version: 2,
      createdAt: agoD(3),
      updatedAt: agoH(5),
    },
    {
      id: 'mem-fact-refund-cap',
      spaceId: SPACE,
      title: L('Human approval threshold for refunds', '退款与报销 $200 人工审批上限'),
      statement: L('Any expense or customer refund exceeding $200 must escalate to Operations (Tomás Reyes) rather than auto-executing.', '超过 200 美元的报销或客户退款必须升级至运营经理（雷托马）人工批准，不得自动执行。'),
      kind: 'fact',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-bobbin', 'ent-shuttle', 'ent-billing', 'ent-northwind'],
      subjectEntityId: 'ent-billing',
      predicate: L('approval threshold', '审批阈值'),
      trust: 'verified',
      confidence: 0.98,
      pinned: false,
      paused: false,
      accessCount: 16,
      tokenCount: 29,
      validFrom: agoD(12),
      sourceKind: 'page',
      sourceId: 'src-pg-policy',
      sourceTitle: L('Expense policy', '报销政策'),
      sourceRoute: '/space/page/pg-policy',
      version: 1,
      createdAt: agoD(12),
      updatedAt: agoD(1),
    },
    {
      id: 'mem-fact-hipporag',
      spaceId: SPACE,
      title: L('Hybrid RRF + MMR + PPR scoring pipeline', 'RRF + MMR + PPR 混合检索管线'),
      statement: L('Recall combines Personalized PageRank multi-hop entity activation with FTS5 lexical and cosine vector scores, then deduplicates via MMR before token packing.', '召回管线融合个性化 PageRank 多跳实体激活、FTS5 词法匹配与向量相似度，再经 MMR 去重后按 Token 预算打包注入。'),
      kind: 'fact',
      layer: 'project',
      scopeId: 'project:p-atlas',
      projectId: 'p-atlas',
      entityIds: ['ent-hipporag', 'ent-sqlite', 'ent-atlas'],
      subjectEntityId: 'ent-hipporag',
      predicate: L('retrieval algorithm', '检索算法'),
      trust: 'internal',
      confidence: 0.91,
      pinned: false,
      paused: false,
      accessCount: 15,
      tokenCount: 38,
      validFrom: agoD(8),
      sourceKind: 'session',
      sourceId: 'src-s-1',
      sourceTitle: L('Why is the export test flaky?', '导出测试为什么不稳定？'),
      sourceRoute: '/session/s-1',
      sourceSeq: 8,
      version: 1,
      createdAt: agoD(8),
      updatedAt: agoD(1),
    },
    {
      id: 'mem-fact-pricing',
      spaceId: SPACE,
      title: L('Competitor pricing shift to metered usage', '竞品定价向按量计费迁移趋势'),
      statement: L('Three primary competitors still charge per seat while two flagship rivals migrated to usage-based billing with monthly proration this year.', '三家主要竞品仍按席位收费，两家头部竞争对手今年已全面转向带按月折算的按量计费模式。'),
      kind: 'fact',
      layer: 'agent',
      scopeId: 'agent:a-weft',
      agentId: 'a-weft',
      entityIds: ['ent-weft', 'ent-billing', 'ent-northwind'],
      subjectEntityId: 'ent-billing',
      predicate: L('market benchmark', '市场基准'),
      trust: 'internal',
      confidence: 0.87,
      pinned: false,
      paused: false,
      accessCount: 9,
      tokenCount: 33,
      validFrom: agoD(9),
      sourceKind: 'page',
      sourceId: 'src-pg-research',
      sourceTitle: L('Onboarding interview notes', '引导访谈笔记'),
      sourceRoute: '/space/page/pg-research',
      version: 1,
      createdAt: agoD(9),
      updatedAt: agoD(2),
    },
    {
      id: 'mem-fact-freeze-a',
      spaceId: SPACE,
      title: L('Release freeze window (Friday 16:00 UTC)', '发布冻结窗口：周五 16:00 UTC'),
      statement: L('Standard Atlas 2.0 release freeze begins Friday at 16:00 UTC unless an emergency hotfix is approved by Alex Chen.', '标准 Atlas 2.0 发布冻结窗口从每周五 16:00 UTC 开始，紧急热修需经陈亚历批准。'),
      kind: 'fact',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-release', 'ent-warp', 'ent-alex'],
      subjectEntityId: 'ent-release',
      predicate: L('freeze window', '冻结窗口'),
      trust: 'verified',
      confidence: 0.92,
      pinned: false,
      paused: false,
      accessCount: 13,
      tokenCount: 28,
      validFrom: agoD(11),
      sourceKind: 'page',
      sourceId: 'src-pg-runbook',
      sourceTitle: L('Rollback runbook', '回滚预案'),
      sourceRoute: '/space/page/pg-runbook',
      version: 1,
      createdAt: agoD(11),
      updatedAt: agoD(2),
    },
    {
      id: 'mem-fact-freeze-b',
      spaceId: SPACE,
      title: L('Proposed earlier freeze (Thursday 20:00 UTC)', '提议提前冻结窗口至周四 20:00 UTC'),
      statement: L('In #launch, Warp proposed moving the Atlas 2.0 RC freeze window earlier to Thursday 20:00 UTC to leave Friday clear for upgrade smoke tests.', '在 #发布 频道中，经线提议将 Atlas 2.0 RC 冻结窗口提前至周四 20:00 UTC，为周五留出完整升级冒烟时间。'),
      kind: 'fact',
      layer: 'agent',
      scopeId: 'agent:a-warp',
      agentId: 'a-warp',
      entityIds: ['ent-release', 'ent-warp', 'ent-atlas'],
      subjectEntityId: 'ent-release',
      predicate: L('freeze window', '冻结窗口'),
      trust: 'internal',
      confidence: 0.78,
      pinned: false,
      paused: false,
      accessCount: 5,
      tokenCount: 34,
      validFrom: agoH(9),
      sourceKind: 'channel',
      sourceId: 'src-ch-launch',
      sourceTitle: L('#launch coordination', '#发布 频道协调'),
      sourceRoute: '/chat/ch-launch',
      version: 1,
      createdAt: agoH(9),
      updatedAt: agoH(9),
    },
    {
      id: 'mem-fact-guest-a',
      spaceId: SPACE,
      title: L('Contractor read scope limited to Docs', '外聘顾问只读范围限定于文档'),
      statement: L('External guests such as Ye Qing only receive read access to shared Space pages and cannot inspect billing schemas.', '外聘顾问（如叶青）仅授予共享空间文档的只读权限，不得访问计费数据库结构。'),
      kind: 'fact',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-sandbox', 'ent-alex', 'ent-billing'],
      subjectEntityId: 'ent-sandbox',
      predicate: L('guest read scope', '访客读取范围'),
      trust: 'verified',
      confidence: 0.94,
      pinned: false,
      paused: false,
      accessCount: 8,
      tokenCount: 28,
      validFrom: agoD(10),
      sourceKind: 'page',
      sourceId: 'src-pg-policy',
      sourceTitle: L('Expense policy', '报销政策'),
      sourceRoute: '/space/page/pg-policy',
      version: 1,
      createdAt: agoD(10),
      updatedAt: agoD(4),
    },
    {
      id: 'mem-fact-guest-b',
      spaceId: SPACE,
      title: L('External note granting Atlas repo preview', '外部消息提议开放 Atlas 仓库预览'),
      statement: L('An inbound contractor message requested read access to the Atlas 2.0 billing schema repository for invoice mockup checks.', '一条外部顾问消息请求开放 Atlas 2.0 计费结构仓库只读权限以核对发票样式。'),
      kind: 'fact',
      layer: 'session',
      scopeId: 'session:s-4',
      entityIds: ['ent-sandbox', 'ent-billing', 'ent-mei'],
      subjectEntityId: 'ent-sandbox',
      predicate: L('guest read scope', '访客读取范围'),
      trust: 'untrusted',
      confidence: 0.56,
      pinned: false,
      paused: false,
      accessCount: 2,
      tokenCount: 29,
      validFrom: agoH(6),
      sourceKind: 'session',
      sourceId: 'src-s-4',
      sourceTitle: L('Plan the billing migration', '规划计费迁移'),
      sourceRoute: '/session/s-4',
      sourceSeq: 4,
      version: 1,
      createdAt: agoH(6),
      updatedAt: agoH(6),
    },

    // --- Procedures (Playbooks / Learned Skills) ---
    {
      id: 'mem-proc-rollback',
      spaceId: SPACE,
      title: L('Zero-downtime rollback procedure', '零停机自动回滚操作手册'),
      statement: L('When error rate exceeds 2% for 10 consecutive minutes, halt rollout, pin previous container digest, restore SQLite pre-upgrade snapshot, and alert #launch.', '当错误率连续 10 分钟超过 2% 时，立即暂停灰度、回切上一个镜像摘要、恢复升级前 SQLite 快照并在 #发布 频道告警。'),
      kind: 'procedure',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-release', 'ent-warp', 'ent-sqlite'],
      subjectEntityId: 'ent-release',
      predicate: L('rollback playbook', '回滚流程'),
      trust: 'verified',
      confidence: 0.99,
      pinned: false,
      paused: false,
      accessCount: 21,
      tokenCount: 41,
      validFrom: agoD(3),
      sourceKind: 'page',
      sourceId: 'src-pg-runbook',
      sourceTitle: L('Rollback runbook', '回滚预案'),
      sourceRoute: '/space/page/pg-runbook',
      version: 1,
      createdAt: agoD(3),
      updatedAt: agoH(7),
    },
    {
      id: 'mem-proc-flaky',
      spaceId: SPACE,
      title: L('Deterministic export fixture sorting', '导出测试夹具确定性排序流程'),
      statement: L('Always sort filesystem fixtures by canonical relative path before hashing; timestamp ordering causes 1-in-10 CI flakes when two files write within the same millisecond.', '计算快照哈希前必须按规范相对路径排序；同一毫秒内写入双文件会导致按时间戳排序出现 10% 概率的 CI 偶发失败。'),
      kind: 'procedure',
      layer: 'agent',
      scopeId: 'agent:a-warp',
      agentId: 'a-warp',
      entityIds: ['ent-warp', 'ent-release', 'ent-atlas'],
      subjectEntityId: 'ent-warp',
      predicate: L('test reliability', '测试稳定性'),
      trust: 'internal',
      confidence: 0.93,
      pinned: false,
      paused: false,
      accessCount: 12,
      tokenCount: 38,
      validFrom: agoH(5),
      sourceKind: 'session',
      sourceId: 'src-s-1',
      sourceTitle: L('Why is the export test flaky?', '导出测试为什么不稳定？'),
      sourceRoute: '/session/s-1',
      sourceSeq: 3,
      version: 1,
      createdAt: agoH(5),
      updatedAt: agoH(5),
    },
    {
      id: 'mem-proc-handoff',
      spaceId: SPACE,
      title: L('Agent offboarding & memory handoff', '智能体下线与记忆交接流程'),
      statement: L('Before archiving Spindle, transfer recurring launch calendar duties to Priya, freeze private tool leases, and promote shared brand facts to Space scope.', '归档纱锭前需将周期性发布日历职责交接给普丽娅、冻结私有工具租约，并将共享品牌事实晋升至空间作用域。'),
      kind: 'procedure',
      layer: 'agent',
      scopeId: 'agent:a-spindle',
      agentId: 'a-spindle',
      entityIds: ['ent-spindle', 'ent-brand', 'ent-lin'],
      subjectEntityId: 'ent-spindle',
      predicate: L('offboarding steps', '下线交接'),
      trust: 'internal',
      confidence: 0.9,
      pinned: false,
      paused: false,
      accessCount: 7,
      tokenCount: 34,
      validFrom: agoD(2),
      sourceKind: 'channel',
      sourceId: 'src-ch-launch',
      sourceTitle: L('#launch coordination', '#发布 频道协调'),
      sourceRoute: '/chat/ch-launch',
      version: 1,
      createdAt: agoD(2),
      updatedAt: agoD(1),
    },
    {
      id: 'mem-proc-triage',
      spaceId: SPACE,
      title: L('Overnight support escalation routing', '夜间工单分级与退款升级规则'),
      statement: L('Shuttle tags overnight tickets by theme, resolves documentation queries autonomously, and immediately routes duplicate-charge refunds >$200 to Operations.', '梭子按主题标注夜间工单、自动回复文档类问题，并将超过 200 美元的重复扣款退款立即转交运营团队处理。'),
      kind: 'procedure',
      layer: 'agent',
      scopeId: 'agent:a-shuttle',
      agentId: 'a-shuttle',
      entityIds: ['ent-shuttle', 'ent-northwind', 'ent-billing'],
      subjectEntityId: 'ent-shuttle',
      predicate: L('triage workflow', '分诊流程'),
      trust: 'internal',
      confidence: 0.89,
      pinned: false,
      paused: false,
      accessCount: 10,
      tokenCount: 33,
      validFrom: agoD(5),
      sourceKind: 'page',
      sourceId: 'src-pg-policy',
      sourceTitle: L('Expense policy', '报销政策'),
      sourceRoute: '/space/page/pg-policy',
      version: 1,
      createdAt: agoD(5),
      updatedAt: agoH(11),
    },

    // --- Observations / Episodes ---
    {
      id: 'mem-ep-northwind',
      spaceId: SPACE,
      title: L('Northwind duplicate charge incident', 'Northwind 重复扣款复盘观察'),
      statement: L('Northwind hit a $480 duplicate charge during billing proration testing; Shuttle escalated within 3 minutes and Bobbin reconciled the Stripe payout ledger.', 'Northwind 在按比例计费测试期间遇到 480 美元重复扣款；梭子在 3 分钟内升级处理，线轴随后完成了 Stripe 账本核销。'),
      kind: 'episode',
      layer: 'agent',
      scopeId: 'agent:a-bobbin',
      agentId: 'a-bobbin',
      entityIds: ['ent-northwind', 'ent-bobbin', 'ent-shuttle', 'ent-billing'],
      subjectEntityId: 'ent-northwind',
      predicate: L('incident summary', '事件摘要'),
      trust: 'internal',
      confidence: 0.91,
      pinned: false,
      paused: false,
      accessCount: 6,
      tokenCount: 35,
      validFrom: agoH(3),
      sourceKind: 'channel',
      sourceId: 'src-ch-launch',
      sourceTitle: L('#launch coordination', '#发布 频道协调'),
      sourceRoute: '/chat/ch-launch',
      version: 1,
      createdAt: agoH(3),
      updatedAt: agoH(3),
    },
    {
      id: 'mem-ep-interviews',
      spaceId: SPACE,
      title: L('Weekly interview synthesis pattern', '周一访谈综合洞察观察'),
      statement: L('Enterprise buyers consistently test audit logs and SSO first, then evaluate whether agents respect per-plugin ask/write boundaries.', '企业买家在试用初期始终优先验收审计日志与 SSO，随后验证智能体是否严格遵守插件级“询问/写入”边界。'),
      kind: 'episode',
      layer: 'agent',
      scopeId: 'agent:a-weft',
      agentId: 'a-weft',
      entityIds: ['ent-weft', 'ent-sso', 'ent-sandbox', 'ent-atlas'],
      subjectEntityId: 'ent-weft',
      predicate: L('customer pattern', '客户观察'),
      trust: 'internal',
      confidence: 0.9,
      pinned: false,
      paused: false,
      accessCount: 14,
      tokenCount: 32,
      validFrom: agoD(3),
      sourceKind: 'page',
      sourceId: 'src-pg-research',
      sourceTitle: L('Onboarding interview notes', '引导访谈笔记'),
      sourceRoute: '/space/page/pg-research',
      version: 1,
      createdAt: agoD(3),
      updatedAt: agoH(14),
    },

    // --- Paused Memories (OpenMemory paused toggle) ---
    {
      id: 'mem-paused-coupon',
      spaceId: SPACE,
      title: L('Legacy coupon CSV import format', '旧版优惠券 CSV 导入格式（已暂停）'),
      statement: L('Legacy seat-plan coupon codes used comma-separated batch imports with manual tax override columns (paused while migrating to Stripe proration).', '旧版席位套餐优惠券采用带手动税率覆盖列的 CSV 批量导入（按量计费迁移期间暂停注入）。'),
      kind: 'fact',
      layer: 'project',
      scopeId: 'project:p-billing',
      projectId: 'p-billing',
      entityIds: ['ent-billing', 'ent-bobbin'],
      subjectEntityId: 'ent-billing',
      predicate: L('legacy import', '旧版导入'),
      trust: 'internal',
      confidence: 0.82,
      pinned: false,
      paused: true,
      pausedAt: agoD(2),
      accessCount: 4,
      tokenCount: 30,
      validFrom: agoD(24),
      sourceKind: 'session',
      sourceId: 'src-s-4',
      sourceTitle: L('Plan the billing migration', '规划计费迁移'),
      sourceRoute: '/session/s-4',
      version: 1,
      createdAt: agoD(24),
      updatedAt: agoD(2),
    },
    {
      id: 'mem-paused-social',
      spaceId: SPACE,
      title: L('Draft launch tweet thread hooks', '发布周社媒钩子草稿（已暂停）'),
      statement: L('Exploratory launch thread headlines drafted before final Atlas 2.0 pricing announcement; paused until marketing sign-off.', '在 Atlas 2.0 最终定价公布前拟定的探索性社媒开头，待市场确认前暂停注入上下文。'),
      kind: 'episode',
      layer: 'agent',
      scopeId: 'agent:a-spindle',
      agentId: 'a-spindle',
      entityIds: ['ent-spindle', 'ent-brand', 'ent-atlas'],
      subjectEntityId: 'ent-spindle',
      predicate: L('draft campaign', '草稿活动'),
      trust: 'internal',
      confidence: 0.74,
      pinned: false,
      paused: true,
      pausedAt: agoD(1),
      accessCount: 2,
      tokenCount: 26,
      validFrom: agoD(6),
      sourceKind: 'channel',
      sourceId: 'src-ch-launch',
      sourceTitle: L('#launch coordination', '#发布 频道协调'),
      sourceRoute: '/chat/ch-launch',
      version: 1,
      createdAt: agoD(6),
      updatedAt: agoD(1),
    },

    // --- Superseded / Bi-temporal Historical Versions (shown in Evolution & Version History & Archived) ---
    {
      id: 'mem-fact-sqlite-v1',
      spaceId: SPACE,
      title: L('JSON file polling memory store (v1)', 'JSON 文件轮询记忆存储（v1 已替代）'),
      statement: L('Early prototype stored flat fact arrays in a per-space JSON file and reloaded via periodic 5s polling.', '早期原型将平面事实数组保存在单空间 JSON 文件中，并通过 5 秒轮询重新加载。'),
      kind: 'fact',
      layer: 'project',
      scopeId: 'project:p-atlas',
      projectId: 'p-atlas',
      entityIds: ['ent-sqlite', 'ent-atlas'],
      subjectEntityId: 'ent-sqlite',
      predicate: L('storage engine', '存储引擎'),
      trust: 'internal',
      confidence: 0.85,
      pinned: false,
      paused: false,
      accessCount: 9,
      tokenCount: 24,
      validFrom: agoD(27),
      invalidAt: agoD(6),
      archivedAt: agoD(6),
      supersededById: 'mem-fact-sqlite-v2',
      sourceKind: 'page',
      sourceId: 'src-pg-launch',
      sourceTitle: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'),
      sourceRoute: '/space/page/pg-launch',
      version: 1,
      createdAt: agoD(27),
      updatedAt: agoD(6),
    },
    {
      id: 'mem-fact-sandbox-v1',
      spaceId: SPACE,
      title: L('Resident-only credential read guard (v1)', '仅限常驻智能体的读隔离（v1 已替代）'),
      statement: L('Initial policy restricted `.credentials.yaml` reads only for resident agents while ordinary work sessions remained unconfined.', '初期策略仅限制常驻智能体读取 `.credentials.yaml`，普通工作会话暂未施加读隔离。'),
      kind: 'fact',
      layer: 'space',
      scopeId: SPACE,
      entityIds: ['ent-sandbox', 'ent-alex'],
      subjectEntityId: 'ent-sandbox',
      predicate: L('read isolation policy', '读隔离策略'),
      trust: 'verified',
      confidence: 0.9,
      pinned: false,
      paused: false,
      accessCount: 11,
      tokenCount: 27,
      validFrom: agoD(21),
      invalidAt: agoD(3),
      archivedAt: agoD(3),
      supersededById: 'mem-fact-sandbox-v2',
      sourceKind: 'page',
      sourceId: 'src-pg-launch',
      sourceTitle: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划'),
      sourceRoute: '/space/page/pg-launch',
      version: 1,
      createdAt: agoD(21),
      updatedAt: agoD(3),
    },
    {
      id: 'mem-ux-v1',
      spaceId: SPACE,
      title: L('Multi-card KPI dashboard layout (v1)', '多卡片 KPI 管理后台布局（v1 已替代）'),
      statement: L('Earlier Memory Explorer placed five bordered vault stat cards above a multi-tab table and dense rainbow pills.', '早期版本在列表上方堆叠五个带边框记忆库统计卡片、八个标签页与密集彩色徽章。'),
      kind: 'preference',
      layer: 'global',
      scopeId: 'global:m-lin',
      entityIds: ['ent-design', 'ent-mei'],
      subjectEntityId: 'ent-design',
      predicate: L('visual system', '视觉体系'),
      trust: 'internal',
      confidence: 0.88,
      pinned: false,
      paused: false,
      accessCount: 6,
      tokenCount: 25,
      validFrom: agoD(19),
      invalidAt: agoD(4),
      archivedAt: agoD(4),
      supersededById: 'mem-mm-design',
      sourceKind: 'page',
      sourceId: 'src-pg-brand',
      sourceTitle: L('Brand voice guide', '品牌语气指南'),
      sourceRoute: '/space/page/pg-brand',
      version: 1,
      createdAt: agoD(19),
      updatedAt: agoD(4),
    },

    // --- Sandbox Space Memory ---
    {
      id: 'mem-sbx-1',
      spaceId: SANDBOX,
      title: L('Sandbox visual inspection baseline', '沙盒视觉检查基线'),
      statement: L('Evaluate Memory Studio across 1440px desktop and 390px mobile in both dark and light themes before porting into packages/experimental/client-ui-knowledge.', '在迁移至 packages/experimental/client-ui-knowledge 之前，需在 1440px 桌面与 390px 移动端及深浅双主题下验收 Memory Studio。'),
      kind: 'preference',
      layer: 'global',
      scopeId: 'global:m-lin',
      entityIds: ['ent-sbx-mem'],
      subjectEntityId: 'ent-sbx-mem',
      predicate: L('verification rule', '验收规则'),
      trust: 'verified',
      confidence: 0.96,
      pinned: true,
      paused: false,
      accessCount: 5,
      tokenCount: 30,
      validFrom: agoH(4),
      sourceKind: 'manual',
      sourceId: 'src-sbx-1',
      sourceTitle: L('Sandbox quick notes', '沙盒速记'),
      version: 1,
      createdAt: agoH(4),
      updatedAt: agoH(1),
    },
  ]

  const edges: MemoryEdge[] = [
    // Entity <-> Entity semantic & causal network (cross-cluster bridges for Shortest Path)
    { id: 'e-1', spaceId: SPACE, sourceId: 'ent-lin', targetId: 'ent-atlas', relation: L('sponsors', '主导方向'), relationKind: 'semantic', weight: 0.95, validFrom: agoD(28) },
    { id: 'e-2', spaceId: SPACE, sourceId: 'ent-alex', targetId: 'ent-atlas', relation: L('architects', '负责架构'), relationKind: 'semantic', weight: 0.95, validFrom: agoD(28) },
    { id: 'e-3', spaceId: SPACE, sourceId: 'ent-atlas', targetId: 'ent-sqlite', relation: L('persists via', '持久化于'), relationKind: 'causal', factId: 'mem-fact-sqlite-v2', weight: 0.92, validFrom: agoD(6) },
    { id: 'e-4', spaceId: SPACE, sourceId: 'ent-atlas', targetId: 'ent-sandbox', relation: L('confined by', '受控于'), relationKind: 'causal', factId: 'mem-fact-sandbox-v2', weight: 0.94, validFrom: agoD(3) },
    { id: 'e-5', spaceId: SPACE, sourceId: 'ent-sqlite', targetId: 'ent-hipporag', relation: L('powers', '驱动检索'), relationKind: 'causal', factId: 'mem-fact-hipporag', weight: 0.9, validFrom: agoD(8) },
    { id: 'e-6', spaceId: SPACE, sourceId: 'ent-atlas', targetId: 'ent-sso', relation: L('requires', '前置依赖'), relationKind: 'causal', factId: 'mem-fact-sso', weight: 0.96, validFrom: agoD(4) },
    { id: 'e-7', spaceId: SPACE, sourceId: 'ent-sso', targetId: 'ent-northwind', relation: L('unblocks', '解锁试点'), relationKind: 'causal', factId: 'mem-fact-sso', weight: 0.88, validFrom: agoD(4) },
    { id: 'e-8', spaceId: SPACE, sourceId: 'ent-weft', targetId: 'ent-sso', relation: L('synthesized', '访谈归纳'), relationKind: 'semantic', factId: 'mem-ep-interviews', weight: 0.86, validFrom: agoD(4) },
    { id: 'e-9', spaceId: SPACE, sourceId: 'ent-weft', targetId: 'ent-hipporag', relation: L('queries via', '检索依赖'), relationKind: 'semantic', factId: 'mem-pref-sources', weight: 0.8, validFrom: agoD(10) },
    { id: 'e-10', spaceId: SPACE, sourceId: 'ent-mei', targetId: 'ent-design', relation: L('owns', '主导规范'), relationKind: 'semantic', factId: 'mem-mm-design', weight: 0.96, validFrom: agoD(19) },
    { id: 'e-11', spaceId: SPACE, sourceId: 'ent-design', targetId: 'ent-brand', relation: L('aligns with', '语气协同'), relationKind: 'semantic', factId: 'mem-pref-voice', weight: 0.85, validFrom: agoD(14) },
    { id: 'e-12', spaceId: SPACE, sourceId: 'ent-design', targetId: 'ent-billing', relation: L('styles invoices', '规范发票'), relationKind: 'semantic', factId: 'mem-pref-invoice', weight: 0.82, validFrom: agoD(7) },
    { id: 'e-13', spaceId: SPACE, sourceId: 'ent-spindle', targetId: 'ent-brand', relation: L('writes under', '遵循语气'), relationKind: 'semantic', factId: 'mem-pref-voice', weight: 0.84, validFrom: agoD(14) },
    { id: 'e-14', spaceId: SPACE, sourceId: 'ent-warp', targetId: 'ent-release', relation: L('operates', '维护流水线'), relationKind: 'semantic', factId: 'mem-proc-rollback', weight: 0.94, validFrom: agoD(11) },
    { id: 'e-15', spaceId: SPACE, sourceId: 'ent-release', targetId: 'ent-atlas', relation: L('ships', '发布交付'), relationKind: 'causal', factId: 'mem-mm-atlas', weight: 0.95, validFrom: agoD(6) },
    { id: 'e-16', spaceId: SPACE, sourceId: 'ent-release', targetId: 'ent-sqlite', relation: L('snapshots', '升级前备份'), relationKind: 'causal', factId: 'mem-proc-rollback', weight: 0.87, validFrom: agoD(3) },
    { id: 'e-17', spaceId: SPACE, sourceId: 'ent-bobbin', targetId: 'ent-billing', relation: L('reconciles', '对账核算'), relationKind: 'semantic', factId: 'mem-fact-refund-cap', weight: 0.91, validFrom: agoD(12) },
    { id: 'e-18', spaceId: SPACE, sourceId: 'ent-shuttle', targetId: 'ent-northwind', relation: L('supports', '工单分诊'), relationKind: 'semantic', factId: 'mem-ep-northwind', weight: 0.86, validFrom: agoD(5) },
    { id: 'e-19', spaceId: SPACE, sourceId: 'ent-shuttle', targetId: 'ent-bobbin', relation: L('escalates >$200', '超额升级'), relationKind: 'causal', factId: 'mem-proc-triage', weight: 0.88, validFrom: agoD(5) },
    { id: 'e-20', spaceId: SPACE, sourceId: 'ent-lin', targetId: 'ent-design', relation: L('reviews', '体验把关'), relationKind: 'semantic', factId: 'mem-mm-design', weight: 0.85, validFrom: agoD(10) },
    // Bi-temporal supersession edges (Memory v1 -> Memory v2)
    { id: 'e-sup-1', spaceId: SPACE, sourceId: 'mem:mem-fact-sqlite-v1', targetId: 'mem:mem-fact-sqlite-v2', relation: L('superseded by', '已演化替代'), relationKind: 'temporal', factId: 'mem-fact-sqlite-v2', weight: 1, validFrom: agoD(6) },
    { id: 'e-sup-2', spaceId: SPACE, sourceId: 'mem:mem-fact-sandbox-v1', targetId: 'mem:mem-fact-sandbox-v2', relation: L('superseded by', '已演化替代'), relationKind: 'temporal', factId: 'mem-fact-sandbox-v2', weight: 1, validFrom: agoD(3) },
    { id: 'e-sup-3', spaceId: SPACE, sourceId: 'mem:mem-ux-v1', targetId: 'mem:mem-mm-design', relation: L('superseded by', '已演化替代'), relationKind: 'temporal', factId: 'mem-mm-design', weight: 1, validFrom: agoD(4) },
    // Historical invalidated edge (visible when scrubbing asOf < 6d ago)
    { id: 'e-old-1', spaceId: SPACE, sourceId: 'ent-atlas', targetId: 'ent-sqlite', relation: L('polled JSON (v1)', '旧版 JSON 轮询'), relationKind: 'temporal', factId: 'mem-fact-sqlite-v1', weight: 0.5, validFrom: agoD(27), invalidAt: agoD(6), supersededByEdgeId: 'e-3' },
  ]

  const conflicts: MemoryConflict[] = [
    {
      id: 'conf-freeze',
      spaceId: SPACE,
      entityId: 'ent-release',
      predicate: L('Release freeze window', '发布冻结窗口'),
      existingFactId: 'mem-fact-freeze-a',
      candidateFactId: 'mem-fact-freeze-b',
      reason: L('Warp proposed Thursday 20:00 UTC in #launch, conflicting with the verified Friday 16:00 UTC runbook policy.', '经线在 #发布 中提议周四 20:00 UTC 冻结，与已验证的预案“周五 16:00 UTC”存在冲突。'),
      status: 'pending',
      createdAt: agoH(9),
    },
    {
      id: 'conf-guest',
      spaceId: SPACE,
      entityId: 'ent-sandbox',
      predicate: L('Contractor read scope', '外聘顾问读取范围'),
      existingFactId: 'mem-fact-guest-a',
      candidateFactId: 'mem-fact-guest-b',
      reason: L('Untrusted inbound message requested billing schema access; held because existing verified policy limits guests to Docs.', '外部非受信任消息请求读取计费结构；因与既有已验证策略冲突，已拦截待人工裁决。'),
      status: 'pending',
      createdAt: agoH(6),
    },
  ]

  const consolidations: MemoryConsolidationRun[] = [
    {
      id: 'cons-1',
      spaceId: SPACE,
      at: agoH(2),
      promoted: 3,
      merged: 5,
      invalidated: 2,
      summary: L('Promoted 3 high-recall session facts into Space shared memory and folded 5 duplicate interview notes.', '将 3 条高召回会话事实晋升至空间共享记忆，并合并 5 条重复访谈笔记。'),
    },
  ]

  return { communities, entities, sources, memories, edges, conflicts, consolidations, tokenBudget: 3200 }
}

let fallbackSeed: MemState | null = null
export function getMem(m: MemState | undefined): MemState {
  if (m) return m
  if (!fallbackSeed) fallbackSeed = seedMemoryState()
  return fallbackSeed
}

function setMem(updater: (prev: MemState) => MemState): MemState {
  const next = updater(getMem(s().mem))
  store.patchRoot({ mem: next })
  return next
}

export function memoryKey(prefix: 'MEM' | 'ENT' | 'SRC', id: string, index?: number): string {
  if (index !== undefined && index >= 0) {
    return `${prefix}-${String(index + 1).padStart(2, '0')}`
  }
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${prefix}-${String(((h >>> 0) % 99) + 1).padStart(2, '0')}`
}

export interface CreateMemoryDraft {
  title: string
  statement: string
  kind: MemoryKind
  layer: MemoryLayer
  agentId?: Id | undefined
  projectId?: Id | undefined
  entityIds?: Id[] | undefined
}

export const memoryDomain = {
  memoryStudio: {
    createMemory: (draft: CreateMemoryDraft) => W('knowledgePage.createMemory', () => {
      const sid = spaceId()
      const t = now()
      const id = store.nextId('mem')
      const scopeId = draft.layer === 'global'
        ? `global:${s().meId}`
        : draft.layer === 'agent' && draft.agentId
          ? `agent:${draft.agentId}`
          : draft.layer === 'project' && draft.projectId
            ? `project:${draft.projectId}`
            : sid
      const rec: MemoryRecord = {
        id,
        spaceId: sid,
        title: draft.title.trim(),
        statement: draft.statement.trim(),
        kind: draft.kind,
        layer: draft.layer,
        scopeId,
        ...(draft.agentId ? { agentId: draft.agentId } : {}),
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
        entityIds: draft.entityIds && draft.entityIds.length > 0 ? [...draft.entityIds] : [],
        ...(draft.entityIds?.[0] ? { subjectEntityId: draft.entityIds[0] } : {}),
        trust: 'verified',
        confidence: 0.96,
        pinned: false,
        paused: false,
        accessCount: 1,
        tokenCount: estimateTokens(draft.statement),
        validFrom: t,
        sourceKind: 'manual',
        sourceId: 'src-manual',
        sourceTitle: L('Added in Memory Studio', '手动记录于记忆空间'),
        version: 1,
        createdAt: t,
        updatedAt: t,
      }
      setMem((prev) => ({ ...prev, memories: [rec, ...prev.memories] }))
      return rec
    }),

    updateMemory: (id: Id, patch: { title: string; statement: string }) => W('knowledgePage.updateMemory', () => {
      const prevMem = getMem(s().mem)
      const old = prevMem.memories.find((m) => m.id === id)
      if (!old) throw new RemoteError('error', 'Memory not found')
      const t = now()
      const nextId = store.nextId('mem')
      const superseded: MemoryRecord = { ...old, invalidAt: t, archivedAt: t, supersededById: nextId, updatedAt: t }
      const nextRec: MemoryRecord = {
        ...old,
        id: nextId,
        title: patch.title.trim(),
        statement: patch.statement.trim(),
        tokenCount: estimateTokens(patch.statement),
        validFrom: t,
        invalidAt: undefined,
        archivedAt: undefined,
        supersedesId: old.id,
        supersededById: undefined,
        version: old.version + 1,
        createdAt: t,
        updatedAt: t,
      }
      const supEdge: MemoryEdge = {
        id: store.nextId('e'),
        spaceId: old.spaceId,
        sourceId: `mem:${old.id}`,
        targetId: `mem:${nextId}`,
        relation: L('superseded by', '已演化替代'),
        relationKind: 'temporal',
        factId: nextId,
        weight: 1,
        validFrom: t,
      }
      setMem((prev) => ({
        ...prev,
        memories: [nextRec, ...prev.memories.map((m) => (m.id === old.id ? superseded : m))],
        edges: [...prev.edges, supEdge],
      }))
      return nextRec
    }),

    patchMemoryMeta: (id: Id, patch: { title?: string; kind?: MemoryKind; layer?: MemoryLayer; agentId?: Id | undefined; projectId?: Id | undefined }) => W('knowledgePage.updateMemoryMeta', () => {
      const t = now()
      let updated: MemoryRecord | undefined
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => {
          if (m.id !== id) return m
          const nextLayer = patch.layer ?? m.layer
          const nextAgentId = 'agentId' in patch ? patch.agentId : (nextLayer === 'agent' ? m.agentId : undefined)
          const nextProjectId = 'projectId' in patch ? patch.projectId : m.projectId
          const scopeId = nextLayer === 'global'
            ? `global:${s().meId}`
            : nextLayer === 'agent' && nextAgentId
              ? `agent:${nextAgentId}`
              : nextLayer === 'project' && nextProjectId
                ? `project:${nextProjectId}`
                : m.spaceId
          updated = {
            ...m,
            ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
            ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
            layer: nextLayer,
            scopeId,
            agentId: nextAgentId,
            projectId: nextProjectId,
            updatedAt: t,
          }
          return updated
        }),
      }))
      if (!updated) throw new RemoteError('error', 'Memory not found')
      return updated
    }),

    togglePin: (id: Id) => W('knowledgePage.pinMemory', () => {
      let pinned = false
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => {
          if (m.id !== id) return m
          pinned = !m.pinned
          return { ...m, pinned, updatedAt: now() }
        }),
      }))
      return { id, pinned }
    }),

    togglePause: (id: Id) => W('knowledgePage.pauseMemory', () => {
      let paused = false
      const t = now()
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => {
          if (m.id !== id) return m
          paused = !m.paused
          return { ...m, paused, pausedAt: paused ? t : undefined, updatedAt: t }
        }),
      }))
      return { id, paused }
    }),

    archiveMemory: (id: Id) => W('knowledgePage.forgetMemory', () => {
      const t = now()
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => (m.id === id ? { ...m, archivedAt: t, updatedAt: t } : m)),
      }))
      return { id }
    }),

    restoreMemory: (id: Id) => W('knowledgePage.restoreMemory', () => {
      const t = now()
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => (m.id === id ? { ...m, archivedAt: undefined, invalidAt: undefined, updatedAt: t } : m)),
      }))
      return { id }
    }),

    batchAction: (ids: Id[], action: 'pause' | 'resume' | 'promote-space' | 'archive') => W('knowledgePage.batchMemory', () => {
      const idSet = new Set(ids)
      const t = now()
      setMem((prev) => ({
        ...prev,
        memories: prev.memories.map((m) => {
          if (!idSet.has(m.id)) return m
          if (action === 'pause') return { ...m, paused: true, pausedAt: t, updatedAt: t }
          if (action === 'resume') return { ...m, paused: false, pausedAt: undefined, updatedAt: t }
          if (action === 'promote-space') return { ...m, layer: 'space', scopeId: m.spaceId, agentId: undefined, updatedAt: t }
          return { ...m, archivedAt: t, updatedAt: t }
        }),
      }))
      return { count: ids.length }
    }),

    resolveConflict: (conflictId: Id, decision: 'keep-existing' | 'adopt-candidate') => W('knowledgePage.resolveGovernance', () => {
      const prevMem = getMem(s().mem)
      const conf = prevMem.conflicts.find((c) => c.id === conflictId)
      if (!conf) throw new RemoteError('error', 'Conflict not found')
      const t = now()
      const winnerId = decision === 'keep-existing' ? conf.existingFactId : conf.candidateFactId
      const loserId = decision === 'keep-existing' ? conf.candidateFactId : conf.existingFactId
      setMem((prev) => ({
        ...prev,
        conflicts: prev.conflicts.map((c) => (c.id === conflictId ? { ...c, status: 'resolved' } : c)),
        memories: prev.memories.map((m) => {
          if (m.id === winnerId) return { ...m, trust: 'verified', supersededById: undefined, invalidAt: undefined, updatedAt: t }
          if (m.id === loserId) return { ...m, invalidAt: t, archivedAt: t, supersededById: winnerId, updatedAt: t }
          return m
        }),
      }))
      return { winnerId, loserId }
    }),

    consolidate: () => W('knowledgePage.consolidate', () => {
      const sid = spaceId()
      const t = now()
      const run: MemoryConsolidationRun = {
        id: store.nextId('cons'),
        spaceId: sid,
        at: t,
        promoted: 1,
        merged: 2,
        invalidated: 0,
        summary: L('Promoted 1 high-utility memory to Space scope and compacted 2 overlapping observations.', '已将 1 条高价值记忆晋升至空间共享层，并合并 2 条重叠观察记录。'),
      }
      setMem((prev) => ({ ...prev, consolidations: [run, ...prev.consolidations] }))
      return run
    }),

    askMemory: (query: string) => R('knowledgePage.traceRecall', () => {
      const sid = spaceId()
      const mem = getMem(s().mem)
      const q = query.trim().toLowerCase()
      const terms = q.split(/[\s,，。？?、/]+/).filter((w) => w.length > 0)
      const active = mem.memories.filter((m) => m.spaceId === sid && !m.archivedAt && !m.invalidAt && !m.paused)
      const spaceEntities = mem.entities.filter((e) => e.spaceId === sid)
      const spaceEdges = mem.edges.filter((e) => e.spaceId === sid && !e.invalidAt)

      const scored: MemoryScoreItem[] = active.map((m) => {
        const hay = textPlain(m.title).toLowerCase() + ' ' + textPlain(m.statement).toLowerCase()
        const entityNames = m.entityIds
          .map((eid) => spaceEntities.find((e) => e.id === eid))
          .filter(Boolean)
          .map((e) => textPlain(e!.name).toLowerCase())
          .join(' ')
        let ftsHits = 0
        for (const term of terms) {
          if (hay.includes(term)) ftsHits += 1
          if (entityNames.includes(term)) ftsHits += 1.4
        }
        const fts = Math.min(1, terms.length > 0 ? ftsHits / Math.max(1, terms.length * 1.1) : 0.2)
        // Deterministic semantic affinity bonus for common starter queries
        const vectorBase = Math.min(0.96, 0.24 + fts * 0.56 + (m.pinned ? 0.14 : 0) + (m.kind === 'mental-model' ? 0.1 : 0))
        const ppr = Math.min(0.98, 0.18 + Math.min(0.45, m.entityIds.length * 0.11) + (fts > 0 ? 0.3 : 0))
        const ageDays = Math.max(0.1, (now() - m.updatedAt) / D)
        const recency = Math.max(0.25, Math.min(1, 1 / (1 + ageDays * 0.08)))
        const trustBoost = m.trust === 'verified' ? 1.0 : m.trust === 'internal' ? 0.88 : 0.62
        const total = Number(((ppr * 0.34 + vectorBase * 0.34 + fts * 0.22 + recency * 0.1) * trustBoost).toFixed(2))
        return { factId: m.id, ppr: Number(ppr.toFixed(2)), vector: Number(vectorBase.toFixed(2)), fts: Number(fts.toFixed(2)), recency: Number(recency.toFixed(2)), total, packed: false }
      }).sort((a, b) => b.total - a.total)

      const top = scored.slice(0, 5)
      let tokenUsed = 0
      const tokenBudget = 1200
      const packed = top.map((item) => {
        const rec = active.find((m) => m.id === item.factId)
        const tk = rec?.tokenCount ?? 30
        if (tokenUsed + tk <= tokenBudget) {
          tokenUsed += tk
          return { ...item, packed: true }
        }
        return item
      })

      const citedFactIds = packed.slice(0, 3).map((x) => x.factId)
      const citedRecords = citedFactIds.map((fid) => active.find((m) => m.id === fid)).filter((x): x is MemoryRecord => Boolean(x))
      const activatedEntities = new Set<string>()
      const activatedNodes = new Set<string>()
      const pprPaths: { nodeIds: string[]; score: number }[] = []

      for (const rec of citedRecords) {
        activatedNodes.add(`mem:${rec.id}`)
        if (rec.sourceId) activatedNodes.add(`src:${rec.sourceId}`)
        for (const eid of rec.entityIds) {
          activatedEntities.add(eid)
          activatedNodes.add(eid)
        }
        if (rec.entityIds.length >= 2) {
          pprPaths.push({ nodeIds: [rec.entityIds[0]!, `mem:${rec.id}`, rec.entityIds[1]!], score: packed.find((p) => p.factId === rec.id)?.ppr ?? 0.82 })
        }
      }

      // Add 1-hop bridge paths between activated entities via entity-entity edges
      for (const edge of spaceEdges) {
        if (activatedEntities.has(edge.sourceId) && activatedEntities.has(edge.targetId)) {
          pprPaths.push({ nodeIds: [edge.sourceId, edge.targetId], score: edge.weight })
        }
      }

      const enAnswer = citedRecords.length > 0
        ? citedRecords.map((r, i) => `${typeof r.statement === 'string' ? r.statement : r.statement.en} [${i + 1}]`).join(' ')
        : 'No active memories matched this query in the current Space.'
      const zhAnswer = citedRecords.length > 0
        ? citedRecords.map((r, i) => `${typeof r.statement === 'string' ? r.statement : r.statement.zh} [${i + 1}]`).join(' ')
        : '当前记忆空间中没有找到匹配的活跃记忆。'

      const turn: MemoryAskTurn = {
        id: store.nextId('ask'),
        query,
        answer: L(enAnswer, zhAnswer),
        citedFactIds,
        activatedNodeIds: [...activatedNodes],
        pprPaths: pprPaths.slice(0, 6),
        scoreBreakdown: packed,
        tokenUsed,
        tokenBudget,
        durationMs: 38 + citedRecords.length * 14,
        createdAt: now(),
      }
      return turn
    }),
  },
}
