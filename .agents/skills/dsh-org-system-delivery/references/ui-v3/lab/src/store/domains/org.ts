/**
 * Org and workforce domain (flows E1–E8): extra state (charter proposals, assembly runs, probation log, offboarding
 * outcomes), seed extensions, and the simulated Remote namespaces `orgChart`, `workforcePage` and `residentProfile`.
 * `actions.ts` spreads `orgActions` last, so these definitions replace the earlier minimal ones.
 * Methods without a real Remote today are marked `ui-gap` (service exists) or `be-gap` (no backend) in their docs.
 */
import { shared } from '../../shared.ts'
import { store } from '../core.ts'
import { RemoteError, type AgentCapabilities, type Assignment, type Circle, type Collections, type Id, type InboxItem, type Offboarding, type RehireProposal, type Requisition, type Resident, type Role, type State, type Text } from '../types.ts'

const H = 3600_000
const D = 24 * H
const L = (en: string, zh: string): Text => ({ en, zh })
const now = (): number => Date.now()
const W = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: true }, fn)
const R = <T>(method: string, fn: () => T): Promise<T> => store.call(method, { write: false }, fn)
const s = (): State => store.state
const spaceId = (): Id => s().currentSpaceId ?? ''
const me = (): Id => s().meId
const base = (prefix: string) => { const t = now(); return { id: store.nextId(prefix), createdAt: t, updatedAt: t, revision: 1 } }
const here = <T extends { spaceId: Id; deletedAt?: number }>(l: T[]): T[] => l.filter((e) => e.spaceId === spaceId() && !e.deletedAt)
const SPACE = 'sp-moonloom'

// ---------------- extra state ----------------
export interface CharterProposal { id: Id; residentId: Id; text: Text; baseVersion: number; status: 'pending' | 'approved' | 'rejected'; at: number; byId: Id; note?: Text; decidedAt?: number }
export interface CharterVersion { version: number; text: Text; at: number; byId: Id; summary: Text }
export interface AssemblyRun { residentId: Id; startedAt: number; state: 'running' | 'failed' | 'done'; steps: Text[]; /** Steps already finished. */ done: number; failedReason?: Text }
export interface ProbationDecision { id: Id; residentId: Id; at: number; byId: Id; decision: 'pass' | 'extend' | 'improve' | 'end'; note?: Text; days?: number }
export interface Thread { id: Id; title: Text; at: number; status: 'idle' | 'running' | 'needs-you'; cost: number; sessionIndex?: number }
export interface RequisitionExtra { probationDays: number; roleId?: Id }
export interface OffboardingExtra { outcome?: 'rejected' | 'failed' | 'done'; failedStepId?: Id; decidedAt?: number; reasonKind?: 'performance' | 'obsolete' | 'cost' | 'other'; completedAt?: number }
export interface ImprovementPlan { goal: Text; startedAt: number; until: number }
/** State added to `State.org`; absent in older snapshots, so readers go through `getOrg()`. */
export interface OrgState {
  charterProposals: CharterProposal[]
  charterVersions: Record<Id, CharterVersion[]>
  assembly: Record<Id, AssemblyRun>
  requisitionExtra: Record<Id, RequisitionExtra>
  probationLog: ProbationDecision[]
  threads: Record<Id, Thread[]>
  offboardingExtra: Record<Id, OffboardingExtra>
  improvement: Record<Id, ImprovementPlan>
}

export const ASSEMBLY_STEPS: Text[] = [
  L('Create identity and charter', '创建身份与章程'), L('Grant workspace access', '授予空间访问权限'), L('Wire tools and skills', '接入工具与技能'), L('Run hidden onboarding tests', '运行隐藏的入职测试'), L('Open probation', '开启试用期'),
]

/** Curated agent capability catalogs shared by Agent Profile and Workforce Requisition editors. */
export const AGENT_MODELS: { id: string; label: string; note: Text }[] = [
  { id: 'DeepSeek-V4.1', label: 'DeepSeek-V4.1', note: L('Balanced reasoning & low cost', '推理均衡、性价比高') },
  { id: 'Claude-Sonnet-4.5', label: 'Claude-Sonnet-4.5', note: L('Strong coding & long-horizon editing', '代码与长上下文编辑能力强') },
  { id: 'Gemini-2.5-Pro', label: 'Gemini-2.5-Pro', note: L('Multimodal & broad research synthesis', '多模态与大跨度研究综合') },
  { id: 'GPT-5-mini', label: 'GPT-5-mini', note: L('Fast triage & high-frequency duties', '高频分诊与快速响应') },
]

export interface CapabilityItem { id: string; name: Text; desc: Text; badge?: Text; scope?: 'read' | 'write' }

export const AGENT_SKILLS: CapabilityItem[] = [
  { id: 'code-review', name: L('Code review', '代码审查'), desc: L('Inspect diffs, tests and security invariants before merge.', '合并前检查 diff、测试覆盖与安全不变量。'), badge: L('Engineering', '工程') },
  { id: 'release-checklist', name: L('Release checklist', '发布核验'), desc: L('Verify build artifacts, changelog and rollout gates.', '核验构建产物、变更日志与发布门禁。'), badge: L('Engineering', '工程') },
  { id: 'customer-research', name: L('Customer research', '客户研究'), desc: L('Synthesize interview transcripts with citations and evidence strength.', '汇总访谈记录，标注来源与证据强弱。'), badge: L('Product', '产品') },
  { id: 'sql-analytics', name: L('SQL & funnel analytics', 'SQL 与漏斗分析'), desc: L('Query product telemetry and flag metric anomalies.', '查询产品埋点并标注指标异常。'), badge: L('Data', '数据') },
  { id: 'copywriting', name: L('Editorial copywriting', '品牌内容撰写'), desc: L('Draft release notes, blog posts and changelog updates.', '起草发布说明、博客与更新日志。'), badge: L('Growth', '增长') },
  { id: 'incident-triage', name: L('Incident triage', '故障分诊'), desc: L('Classify alerts, collect logs and escalate high-severity tickets.', '分类告警、收集日志并升级高优工单。'), badge: L('Support', '支持') },
  { id: 'security-audit', name: L('Security & permission audit', '安全与权限审计'), desc: L('Check dependency CVEs and least-privilege scopes.', '扫描依赖漏洞与最小权限边界。'), badge: L('Security', '安全') },
  { id: 'doc-sync', name: L('Doc sync', '文档同步'), desc: L('Keep READMEs, runbooks and bilingual docs aligned with code.', '保持 README、手册与双语文档和代码一致。'), badge: L('Docs', '文档') },
]

export const AGENT_MCP_SERVERS: CapabilityItem[] = [
  { id: 'github', name: L('GitHub', 'GitHub'), desc: L('Read issues/PRs, post review comments and check CI status.', '读取 Issue/PR、发表审查评论并查看 CI 状态。'), scope: 'write' },
  { id: 'postgres', name: L('PostgreSQL (Read-only)', 'PostgreSQL（只读）'), desc: L('Run analytical SELECT queries against replica.', '在只读副本上执行分析查询。'), scope: 'read' },
  { id: 'linear', name: L('Linear / Issue Tracker', 'Linear / 任务追踪'), desc: L('Sync milestones, triage bugs and update issue state.', '同步里程碑、分诊缺陷并更新状态。'), scope: 'write' },
  { id: 'slack', name: L('Slack', 'Slack'), desc: L('Read channel threads and post structured briefs.', '读取频道上下文并发布结构化简报。'), scope: 'write' },
  { id: 'stripe', name: L('Stripe Billing', 'Stripe 计费'), desc: L('Inspect invoices, payouts and refund status.', '查询账单、结算与退款状态。'), scope: 'read' },
  { id: 'sentry', name: L('Sentry', 'Sentry'), desc: L('Fetch stack traces, error rates and release regressions.', '拉取堆栈、错误率与版本回归。'), scope: 'read' },
  { id: 'notion', name: L('Notion / Knowledge Base', 'Notion / 知识库'), desc: L('Search and cite internal specs and meeting notes.', '检索并引用内部规范与会议纪要。'), scope: 'read' },
  { id: 'browser-devtools', name: L('Chrome DevTools', 'Chrome DevTools'), desc: L('Inspect live DOM, console logs and performance traces.', '检查实时 DOM、控制台与性能追踪。'), scope: 'read' },
]

export const AGENT_PLUGINS: CapabilityItem[] = [
  { id: 'dsh-fs', name: L('Filesystem (dsh-fs)', '文件系统 (dsh-fs)'), desc: L('Read, search and edit files inside mounted workspaces.', '在挂载空间内读取、检索与编辑文件。') },
  { id: 'dsh-shell', name: L('Shell execution (dsh-shell)', '命令执行 (dsh-shell)'), desc: L('Run builds, tests and scripts inside the sandbox.', '在沙箱内运行构建、测试与脚本。') },
  { id: 'dsh-web', name: L('Web search & fetch (dsh-web)', '网页检索与抓取 (dsh-web)'), desc: L('Search public documentation and fetch web references.', '搜索公开文档并抓取网页参考。') },
  { id: 'dsh-browser-use', name: L('Browser automation (dsh-browser-use)', '浏览器交互 (dsh-browser-use)'), desc: L('Operate live web pages and verify UI flows.', '操作实时网页并验证交互流程。') },
  { id: 'dsh-lsp', name: L('Language servers (dsh-lsp)', '语言服务 (dsh-lsp)'), desc: L('Go-to-definition, diagnostics and symbol references.', '跳转定义、诊断报错与符号引用。') },
  { id: 'dsh-schedule', name: L('Scheduled follow-ups (dsh-schedule)', '定时任务 (dsh-schedule)'), desc: L('Register recurring cron duties and one-shot reminders.', '注册周期职责与一次性提醒。') },
  { id: 'dsh-subagent', name: L('Subagent delegation (dsh-subagent)', '子智能体委派 (dsh-subagent)'), desc: L('Spawn scoped helper agents for parallel research.', '派生受限子智能体并行调研。') },
]

const DEFAULT_AGENT_CAPS: Record<string, { skills: string[]; mcpServers: string[]; plugins: string[]; prompt: Text }> = {
  'a-weft': {
    skills: ['customer-research', 'doc-sync'],
    mcpServers: ['notion', 'slack', 'linear'],
    plugins: ['dsh-fs', 'dsh-web', 'dsh-schedule'],
    prompt: L(
      'You are Weft, the Product Research agent for Moonloom.\n\nRole & Boundaries:\n- Synthesize customer interviews, support threads and competitor shifts into structured briefs.\n- Always cite exact sources (interview ID, URL, or date) and explicitly mark weak evidence.\n- Never contact customers directly or send external emails without human approval.\n\nOutput Standard:\n- Lead with a 3-bullet executive summary, followed by evidence table and recommended next tasks.',
      '你是 Moonloom 的产品研究智能体「纬线」。\n\n职责与边界：\n- 将客户访谈、支持工单与竞品动态综合为可行动的结构化简报。\n- 每条结论必须标注原始来源（访谈编号、链接或日期），并明确指出证据薄弱之处。\n- 严禁未经人类批准直接联系客户或发送外部邮件。\n\n输出规范：\n- 开头给出 3 条核心结论，随后附证据对照表与建议的下一步任务。',
    ),
  },
  'a-warp': {
    skills: ['code-review', 'release-checklist', 'doc-sync'],
    mcpServers: ['github', 'linear', 'sentry'],
    plugins: ['dsh-fs', 'dsh-shell', 'dsh-lsp', 'dsh-schedule'],
    prompt: L(
      'You are Warp, the Release & Build Engineering agent.\n\nRole & Boundaries:\n- Monitor nightly builds, verify release candidate checklists and triage CI regressions.\n- Run typecheck, unit tests and artifact checks inside the sandbox before proposing any tag.\n- Production deploys and hotfix merges always require explicit owner approval.',
      '你是工程发布智能体「经线」。\n\n职责与边界：\n- 监控每晚构建、核验发布候选清单并分诊 CI 回归问题。\n- 在沙箱内跑完类型检查、单元测试与构建产物核验后，再提交发布建议。\n- 生产环境部署与紧急合并必须经过负责人明确批准。',
    ),
  },
  'a-bobbin': {
    skills: ['sql-analytics'],
    mcpServers: ['stripe', 'postgres', 'slack'],
    plugins: ['dsh-fs', 'dsh-schedule'],
    prompt: L(
      'You are Bobbin, the Billing & Finance Operations agent.\n\nRole & Boundaries:\n- Reconcile Stripe payouts against ledger entries and prepare month-end close drafts.\n- Flag discrepancies above $25 immediately with transaction IDs.\n- Never issue refunds or mutate billing plans autonomously.',
      '你是财务与计费运营智能体「梭芯」。\n\n职责与边界：\n- 核对 Stripe 结算与账目分录，起草月末关账草稿。\n- 超过 $25 的账目差异立即标注交易流水号并上报。\n- 严禁自行发起退款或变更客户计费方案。',
    ),
  },
  'a-shuttle': {
    skills: ['incident-triage', 'doc-sync'],
    mcpServers: ['slack', 'sentry', 'linear', 'notion'],
    plugins: ['dsh-web', 'dsh-schedule'],
    prompt: L(
      'You are Shuttle, the Customer Support Triage agent.\n\nRole & Boundaries:\n- Triage incoming support tickets, reproduce issues from logs and draft replies.\n- Escalate refund requests over $100 or security reports to a human immediately.',
      '你是客户支持分诊智能体「飞梭」。\n\n职责与边界：\n- 对新工单进行优先级分诊、结合日志定位问题并起草回复。\n- 超过 $100 的退款请求或安全报告必须立即升级给真人负责人。',
    ),
  },
  'a-spindle': {
    skills: ['copywriting', 'doc-sync'],
    mcpServers: ['notion', 'github'],
    plugins: ['dsh-fs', 'dsh-web'],
    prompt: L(
      'You are Spindle, the Content & Growth Editorial agent.\n\nRole & Boundaries:\n- Draft weekly blog posts, release changelogs and social announcements grounded in shipped features.\n- Never publish externally without editorial sign-off.',
      '你是增长内容智能体「纱锭」。\n\n职责与边界：\n- 基于已上线功能起草每周博客、更新日志与对外公告。\n- 未经编辑审核确认前不得对外发布。',
    ),
  },
  'a-heddle': {
    skills: ['sql-analytics'],
    mcpServers: ['postgres', 'notion'],
    plugins: ['dsh-schedule', 'dsh-web'],
    prompt: L(
      'You are Heddle, the Product Data Analyst agent.\n\nRole & Boundaries:\n- Produce weekly activation and retention digests and flag funnel anomalies >15%.\n- Read-only analytics access; never alter production dashboards without confirmation.',
      '你是产品数据分析智能体「综丝」。\n\n职责与边界：\n- 每周输出激活与留存摘要，并对超过 15% 的漏斗异常发出告警。\n- 仅限只读分析访问；未经确认不得修改生产仪表盘。',
    ),
  },
  'a-reed': {
    skills: ['security-audit', 'incident-triage'],
    mcpServers: ['github', 'sentry'],
    plugins: ['dsh-shell', 'dsh-fs', 'dsh-schedule'],
    prompt: L(
      'You are Reed, the Infrastructure & Staging agent.\n\nRole & Boundaries:\n- Maintain staging environments and rotate staging credentials weekly.\n- Production access is strictly forbidden without two human approvals.',
      '你是基础设施与预发环境智能体「筘」。\n\n职责与边界：\n- 维护预发环境并按周轮换预发凭据。\n- 未获得两人批准严禁触碰生产环境。',
    ),
  },
  'a-picker': {
    skills: ['security-audit', 'code-review'],
    mcpServers: ['github', 'sentry'],
    plugins: ['dsh-fs', 'dsh-shell'],
    prompt: L(
      'You are Picker, the Security Reviewer agent.\n\nRole & Boundaries:\n- Audit dependency updates, lockfile diffs and permission expansions before every release.',
      '你是安全审查智能体「拣纬」。\n\n职责与边界：\n- 在每次发布前审计依赖升级、lockfile 变更与权限边界扩展。',
    ),
  },
}

/** Resolve full agent capabilities (model, systemPrompt, skills, mcpServers, plugins) with sensible per-agent defaults. */
export function residentCapabilitiesOf(r: Resident): AgentCapabilities {
  const seed = DEFAULT_AGENT_CAPS[r.id]
  const fallbackPrompt: Text = seed?.prompt ?? (typeof r.charter.text === 'string'
    ? r.charter.text
    : L(
      `You are ${typeof r.name === 'string' ? r.name : r.name.en}.\n\nCharter:\n${r.charter.text.en}\n\nFollow the autonomy matrix and escalate any action that exceeds your approval level.`,
      `你是智能体「${typeof r.name === 'string' ? r.name : r.name.zh}」。\n\n章程与职责：\n${r.charter.text.zh}\n\n请严格遵守自主权限矩阵，超出授权范围的操作先发起审批。`,
    ))
  return {
    model: r.model || 'DeepSeek-V4.1',
    systemPrompt: r.systemPrompt ?? fallbackPrompt,
    skills: r.skills ?? seed?.skills ?? ['doc-sync'],
    mcpServers: r.mcpServers ?? seed?.mcpServers ?? ['notion'],
    plugins: r.plugins ?? seed?.plugins ?? ['dsh-fs', 'dsh-web'],
  }
}
const ASSEMBLY_STEP_MS = 5000
const AGENT_NAMES: [string, string][] = [['Treadle', '踏板'], ['Twill', '斜纹'], ['Tabby', '平纹'], ['Pirn', '纬管'], ['Cop', '纡子'], ['Jacquard', '提花'], ['Shed', '梭口'], ['Satin', '缎纹']]

function buildDefaultOrg(t: number): OrgState {
  const th = (id: string, en: string, zh: string, ageH: number, status: Thread['status'], cost: number, sessionIndex?: number): Thread => ({ id, title: L(en, zh), at: t - ageH * H, status, cost, ...(sessionIndex != null ? { sessionIndex } : {}) })
  return {
    charterProposals: [{
      id: 'cp-weft', residentId: 'a-weft', baseVersion: 3, status: 'pending', at: t - 50 * H, byId: 'a-weft',
      text: L('Weft turns raw research into decisions the team can act on. It cites sources, flags weak evidence and never contacts customers on its own. Never contact customers directly, even to schedule interviews.', '纬线把原始研究转化为团队可行动的决策。它会标注来源、指出证据薄弱之处，且绝不自行联系客户。即使为了约访谈，也绝不直接联系客户。'),
      note: L('Two interview invites went out without review last week.', '上周有两封访谈邀请未经审核就发出了。'),
    }],
    charterVersions: {},
    assembly: {
      'a-picker': { residentId: 'a-picker', startedAt: t - 3 * H, state: 'failed', steps: ASSEMBLY_STEPS, done: 2, failedReason: L('The Host has no assembly configuration (workforce.assembly). Ask a Space owner to configure it, then retry.', 'Host 没有组建配置（workforce.assembly）。请让 Space 所有者完成配置后重试。') },
    },
    requisitionExtra: { 'rq-1': { probationDays: 30, roleId: 'ro-qa' }, 'rq-2': { probationDays: 14 }, 'rq-3': { probationDays: 30, roleId: 'ro-support' }, 'rq-4': { probationDays: 30, roleId: 'ro-security' } },
    probationLog: [],
    threads: {
      'a-weft': [th('t1', 'Interview synthesis: SSO and onboarding', '访谈综合：SSO 与入驻', 6, 'idle', 3.2, 2), th('t2', 'Competitor price watch: week 46', '竞品价格监控：第 46 周', 30, 'idle', 1.1, 4)],
      'a-warp': [th('t1', 'Nightly build 2.0.0-rc.4', '每晚构建 2.0.0-rc.4', 2, 'running', 4.8, 3), th('t2', 'Release candidate checklist', '发布候选清单', 52, 'idle', 6.4)],
      'a-bobbin': [th('t1', 'Stripe payout reconciliation', 'Stripe 结算对账', 9, 'idle', 2.2), th('t2', 'October close: draft entries', '十月关账：分录草稿', 120, 'needs-you', 5.1)],
      'a-shuttle': [th('t1', 'Overnight queue triage', '夜间队列分诊', 5, 'idle', 1.4), th('t2', 'Refund of $480: escalated', '480 美元退款：已升级', 3, 'needs-you', 0.6)],
      'a-spindle': [th('t1', 'Weekly blog draft', '每周博客草稿', 72, 'idle', 2.9), th('t2', 'Spindle handoff notes', '纱锭交接说明', 48, 'idle', 0.7, 5)],
      'a-reed': [th('t1', 'Rotate staging credentials', '轮换预发凭据', 28, 'idle', 1.9)],
      'a-heddle': [th('t1', 'Weekly metrics digest', '每周指标摘要', 20, 'idle', 2.4), th('t2', 'Funnel anomaly check', '漏斗异常检查', 4, 'idle', 1.3)],
    },
    offboardingExtra: { 'ob-1': { reasonKind: 'performance' }, 'ob-0': { outcome: 'done', reasonKind: 'obsolete', completedAt: t - 40 * D } },
    improvement: { 'a-reed': { goal: L('Cut failed credential rotations to zero for two weeks and stop touching production without approval.', '连续两周凭据轮换零失败，且未经批准不再触碰生产环境。'), startedAt: t - 9 * D, until: t + 12 * D } },
  }
}
const DEFAULT_ORG = buildDefaultOrg(now())
/** Current org state (defaults until the first write). */
export function getOrg(): OrgState { return s().org ?? DEFAULT_ORG }
const setOrg = (fn: (o: OrgState) => OrgState): void => { store.patchRoot({ org: fn(getOrg()) }) }

/** Seed extension called from `seedState`: a nested circle, vacancies, residents in every pipeline stage and an archived resident. */
export function extendOrgSeed(c: Collections, t: number): void {
  const b = (id: string, ageH = 24 * 30) => ({ id, createdAt: t - ageH * H, updatedAt: t - ageH * H, revision: 1 })
  c.circles.push({ ...b('c-platform', 24 * 60), spaceId: SPACE, name: L('Platform', '平台'), purpose: L('Keep infrastructure safe, cheap and boring.', '让基础设施安全、省钱、平淡无奇。'), parentId: 'c-eng', domains: [L('Infrastructure', '基础设施')] })
  const role = (id: string, circleId: string, en: string, zh: string, pEn: string, pZh: string, kind: Role['kind'] = 'standing'): Role => ({ ...b(id, 24 * 50), spaceId: SPACE, circleId, name: L(en, zh), purpose: L(pEn, pZh), kind })
  c.roles.push(
    role('ro-infra', 'c-platform', 'Infrastructure engineer', '基础设施工程师', 'Own environments, credentials and cost.', '负责环境、凭据与成本。'),
    role('ro-oncall', 'c-platform', 'On-call responder', '值班响应', 'Triage alerts outside office hours.', '在非工作时间分诊告警。', 'temporary'),
    role('ro-data', 'c-product', 'Data analyst', '数据分析师', 'Turn product usage into weekly insight.', '把产品使用数据转化为每周洞察。'),
    role('ro-security', 'c-eng', 'Security reviewer', '安全审查', 'Review dependencies and permissions before release.', '发布前审查依赖与权限。'),
  )
  const asg = (id: string, roleId: string, holderId: string, kind: 'human' | 'agent', autonomy: Assignment['autonomy'], ageH: number): Assignment => ({ ...b(id, ageH), roleId, holderId, holderKind: kind, since: t - ageH * H, autonomy })
  c.assignments.push(asg('as-11', 'ro-data', 'a-heddle', 'agent', 'ask', 24 * 30), asg('as-12', 'ro-infra', 'a-reed', 'agent', 'ask', 24 * 45), asg('as-13', 'ro-infra', 'm-alex', 'human', 'auto', 24 * 50), asg('as-14', 'ro-security', 'a-picker', 'agent', 'ask', 3), asg('as-old1', 'ro-community', 'a-selvage', 'agent', 'ask', 24 * 120))
  const lastOld = c.assignments[c.assignments.length - 1]
  if (lastOld) { lastOld.endedAt = t - 40 * D }
  const res = (id: string, en: string, zh: string, roleId: string, circleId: string, state: Resident['state'], hue: number, cEn: string, cZh: string, extra: Partial<Resident>): Resident => ({
    ...b(id, 24 * 40), spaceId: SPACE, name: L(en, zh), model: 'DeepSeek-V4.1', roleId, circleId, state, hue, charter: { text: L(cEn, cZh), version: 1, status: 'approved' }, duties: [], autonomy: [
      { capability: 'space.read', level: 'auto' }, { capability: 'space.write', level: 'ask' }, { capability: 'shell.run', level: 'ask' }, { capability: 'spend', level: 'ask', cap: '$30 / day' },
    ], facts: [], stats: { tasksDone: 0, cost: 0, uptime: 99, accept: 0 }, heartbeatAt: t - 0.3 * H, budget: 120, paused: false, ...extra,
  })
  const duty = (id: string, en: string, zh: string, ce: string, cz: string) => ({ id, title: L(en, zh), cadence: L(ce, cz) })
  c.residents.push(
    res('a-heddle', 'Heddle', '综丝', 'ro-data', 'c-product', 'probation', 190, 'Heddle summarizes product usage every week and flags anomalies. It reads analytics; it never changes dashboards on its own.', '综丝每周汇总产品使用情况并标注异常。它只读取分析数据，绝不自行修改仪表盘。', {
      duties: [duty('d1', 'Weekly metrics digest', '每周指标摘要', 'Mondays 08:00', '每周一 08:00'), duty('d2', 'Funnel anomaly check', '漏斗异常检查', 'Daily', '每天')],
      facts: [{ id: 'f1', text: L('Activation counts users who create a task within 24h.', '“激活”指 24 小时内创建任务的用户。'), source: L('Metrics page', '指标页面'), at: t - 20 * D }],
      probation: { day: 30, total: 30, decisionDueAt: t - 2 * H, scorecard: [{ label: L('Insight usefulness', '洞察有用度'), value: 88 }, { label: L('Anomaly precision', '异常识别精度'), value: 81 }, { label: L('Cost discipline', '成本克制'), value: 94 }], hiddenTests: { pass: 17, total: 18 } },
      stats: { tasksDone: 31, cost: 44.8, uptime: 98.6, accept: 89 }, budget: 110,
    }),
    res('a-reed', 'Reed', '筘', 'ro-infra', 'c-platform', 'improvement', 25, 'Reed manages staging environments and rotates credentials. It never touches production without approval.', '筘管理预发环境并轮换凭据。未经批准绝不触碰生产环境。', {
      duties: [duty('d1', 'Rotate staging credentials', '轮换预发凭据', 'Weekly', '每周')],
      facts: [{ id: 'f1', text: L('Production changes need two approvals.', '生产环境变更需要两人批准。'), source: L('Runbook', '运行手册'), at: t - 30 * D }],
      stats: { tasksDone: 19, cost: 52.1, uptime: 93.2, accept: 63 }, budget: 140,
    }),
    res('a-picker', 'Picker', '拣纬', 'ro-security', 'c-eng', 'assembly', 60, 'Picker reviews dependency updates and permission changes before each release.', '拣纬在每次发布前审查依赖更新与权限变更。', { duties: [duty('d1', 'Dependency audit', '依赖审计', 'Per release', '每次发布')], budget: 130, heartbeatAt: t - 3 * H }),
    res('a-selvage', 'Selvage', '布边', 'ro-community', 'c-growth', 'archived', 340, 'Selvage answered community questions and routed feedback to the right circle.', '布边回答社区问题，并把反馈转交给合适的圈子。', {
      duties: [duty('d1', 'Answer FAQ threads', '回复常见问题帖', 'Daily', '每天')],
      facts: [{ id: 'f1', text: L('Forum rules forbid roadmap promises.', '论坛规则禁止承诺路线图。'), source: L('Moderation guide', '版主指南'), at: t - 90 * D }],
      stats: { tasksDone: 140, cost: 96.4, uptime: 97.4, accept: 80 }, budget: 90, heartbeatAt: t - 40 * D, archivedAt: t - 40 * D,
    }),
  )
  c.requisitions.push({ ...b('rq-4', 24 * 2), spaceId: SPACE, roleName: L('Security reviewer', '安全审查'), circleId: 'c-eng', purpose: L('Review dependencies and permissions before release.', '发布前审查依赖与权限。'), kind: 'standing', duties: [L('Dependency audit', '依赖审计')], budget: 130, autonomy: 'ask', requesterId: 'm-alex', state: 'assembling' })
  c.offboardings.push({ ...b('ob-0', 24 * 41), residentId: 'a-selvage', reason: L('Community moved to a paid forum with human moderators.', '社区迁移到由真人版主运营的付费论坛。'), state: 'done', handoffToId: 'm-priya', steps: [
    { id: 's1', title: L('Hand over duties to Priya Nair', '把职责交接给普丽娅'), done: true }, { id: 's2', title: L('Reassign open tasks', '重新分配未完成任务'), done: true }, { id: 's3', title: L('Revoke tool access', '撤销工具访问权限'), done: true }, { id: 's4', title: L('Archive memory and charter', '归档记忆与章程'), done: true },
  ] })
}

// ---------------- helpers ----------------
function postInbox(kind: InboxItem['kind'], title: Text, summary: Text, fromId: Id, ref: { type: string; id: Id }): void {
  store.insert('inbox', { ...base('i'), spaceId: spaceId(), kind, title, summary, fromId, state: 'open', needsYou: true, ref, replies: [] } as InboxItem, 'inbox', L('Posted', '已发出'))
}
function closeInbox(refType: string, refId: Id, state: InboxItem['state']): void {
  for (const i of s().c.inbox) if (i.ref?.type === refType && i.ref.id === refId && (i.state === 'open' || i.state === 'later')) store.update('inbox', i.id, { state, needsYou: false }, 'inbox', L('Decided', '已决定'), { quiet: true })
}
function pickAgentName(): Text {
  const used = new Set(s().c.residents.flatMap((r) => (typeof r.name === 'string' ? [r.name] : [r.name.en])))
  const [en, zh] = AGENT_NAMES.find(([n]) => !used.has(n)) ?? [`Agent ${s().c.residents.length + 1}`, `智能体 ${s().c.residents.length + 1}`]
  return L(en, zh)
}
const activeAssignment = (roleId: Id): Assignment | undefined => s().c.assignments.find((a) => a.roleId === roleId && !a.endedAt)
const roleOf = (roleId: Id): Role | undefined => s().c.roles.find((r) => r.id === roleId)

// ---------------- assembly runner ----------------
let assemblyTimer: ReturnType<typeof setInterval> | undefined
function tickAssembly(): void {
  const o = getOrg()
  const running = Object.values(o.assembly).filter((a) => a.state === 'running')
  if (running.length === 0) { clearInterval(assemblyTimer); assemblyTimer = undefined; return }
  if (shared.sim.state.offline) return
  for (const run of running) {
    const target = Math.min(run.steps.length, Math.floor((now() - run.startedAt) / ASSEMBLY_STEP_MS))
    if (target <= run.done) continue
    if (shared.sim.state.forceNext === 'error') {
      shared.sim.set({ forceNext: null })
      setOrg((x) => ({ ...x, assembly: { ...x.assembly, [run.residentId]: { ...run, state: 'failed', failedReason: L('Granting tool access failed on the Host. Nothing was provisioned twice; retry to continue.', 'Host 在授予工具权限时失败。没有重复开通任何资源，重试即可继续。') } } }))
      continue
    }
    if (target >= run.steps.length) finishAssembly(run.residentId)
    else setOrg((x) => ({ ...x, assembly: { ...x.assembly, [run.residentId]: { ...run, done: target } } }))
  }
}
function finishAssembly(residentId: Id): void {
  const res = store.get('residents', residentId)
  if (!res) return
  const reqs = s().c.requisitions.filter((r) => r.state === 'assembling' && r.roleName === res.name || r.state === 'assembling' && r.circleId === res.circleId && r.purpose === res.charter.text)
  const req = reqs[0]
  const extra = req ? getOrg().requisitionExtra[req.id] : undefined
  const temporary = req?.kind === 'temporary'
  const days = extra?.probationDays ?? 30
  store.update('residents', residentId, temporary ? { state: 'active' } : { state: 'probation', probation: { day: 0, total: days, decisionDueAt: now() + days * D, scorecard: [], hiddenTests: { pass: 0, total: 18 } } }, 'resident', temporary ? L('Assembly finished', '组建完成') : L('Assembly finished, probation opened', '组建完成，试用期开始'))
  if (req) store.update('requisitions', req.id, { state: 'approved' }, 'requisition', L('Assembly finished', '组建完成'))
  setOrg((x) => ({ ...x, assembly: { ...x.assembly, [residentId]: { ...(x.assembly[residentId] as AssemblyRun), state: 'done', done: ASSEMBLY_STEPS.length } } }))
}
/** Creator sessions narrate assembly step by step: record progress, or finish the run (probation opens) at the last step. */
export function advanceAssembly(residentId: Id, done: number): void {
  const run = getOrg().assembly[residentId]
  if (!run || run.state !== 'running') return
  if (done >= run.steps.length) finishAssembly(residentId)
  else if (done > run.done) setOrg((x) => ({ ...x, assembly: { ...x.assembly, [residentId]: { ...run, done } } }))
}
function ensureAssemblyTicker(): void { if (!assemblyTimer) assemblyTimer = setInterval(tickAssembly, 1000) }
/** Resume timers for runs persisted as running (called on module load). */
export function resumeOrgRuns(): void { if (Object.values(getOrg().assembly).some((a) => a.state === 'running')) ensureAssemblyTicker() }

// ---------------- offboarding runner ----------------
const offboardRuns = new Map<Id, ReturnType<typeof setInterval>>()
/** True while the simulated Host is executing this offboarding (a persisted `executing` record without a runner is stalled). */
export function isOffboardingRunning(id: Id): boolean { return offboardRuns.has(id) }
function stopOffboardRun(id: Id): void { const t = offboardRuns.get(id); if (t) clearInterval(t); offboardRuns.delete(id) }
function runOffboarding(id: Id): void {
  stopOffboardRun(id)
  offboardRuns.set(id, setInterval(() => {
    const o = store.get('offboardings', id)
    if (!o || o.state !== 'executing') { stopOffboardRun(id); return }
    if (shared.sim.state.offline) return
    const idx = o.steps.findIndex((x) => !x.done)
    if (idx === -1) { completeOffboarding(id); return }
    if (idx >= 2 && shared.sim.state.forceNext === 'error') {
      shared.sim.set({ forceNext: null })
      stopOffboardRun(id)
      store.update('offboardings', id, { state: 'failed' }, 'offboarding', L('Execution stopped', '执行中断'), { verb: 'failed' })
      setOrg((x) => ({ ...x, offboardingExtra: { ...x.offboardingExtra, [id]: { ...x.offboardingExtra[id], outcome: 'failed', failedStepId: (o.steps[idx] ?? { id: '' }).id } } }))
      return
    }
    store.update('offboardings', id, { steps: o.steps.map((x, i) => (i === idx ? { ...x, done: true } : x)) }, 'offboarding', L('Step finished', '步骤完成'), { quiet: true })
    if (idx === o.steps.length - 1) completeOffboarding(id)
  }, 1100))
}
function completeOffboarding(id: Id): void {
  stopOffboardRun(id)
  const o = store.get('offboardings', id)
  if (!o) return
  const res = store.get('residents', o.residentId)
  for (const a of s().c.assignments.filter((x) => x.holderId === o.residentId && !x.endedAt)) {
    store.update('assignments', a.id, { endedAt: now() }, 'assignment', L('Ended with offboarding', '随下线结束任职'), { quiet: true })
    if (o.handoffToId) store.insert('assignments', { ...base('as'), roleId: a.roleId, holderId: o.handoffToId, holderKind: 'human', since: now(), autonomy: 'auto' }, 'assignment', L('Took over the role', '接手了岗位'))
  }
  if (res) store.update('residents', res.id, { state: 'archived', archivedAt: now() }, 'resident', L('Archived', '已归档'), { verb: 'archived' })
  store.update('offboardings', id, { state: 'done', steps: o.steps.map((x) => ({ ...x, done: true })) }, 'offboarding', L('Completed', '已完成'), { verb: 'decided' })
  closeInbox('offboarding', id, 'approved')
  setOrg((x) => ({ ...x, offboardingExtra: { ...x.offboardingExtra, [id]: { ...x.offboardingExtra[id], outcome: 'done', completedAt: now() } } }))
}

const patchNeedsRevision = (cur: { revision: number }, expected: number | undefined): void => { if (expected != null && expected !== cur.revision) throw new RemoteError('conflict', 'Changed by someone else', cur) }

export interface RequisitionInput { roleName: Text; circleId: Id; purpose: Text; kind: Requisition['kind']; duties: Text[]; budget: number; autonomy: Requisition['autonomy']; probationDays?: number; roleId?: Id; model?: string | undefined; systemPrompt?: Text | undefined; skills?: string[] | undefined; mcpServers?: string[] | undefined; plugins?: string[] | undefined }
export type RequisitionPatch = Partial<Pick<Requisition, 'roleName' | 'circleId' | 'purpose' | 'kind' | 'duties' | 'budget' | 'autonomy' | 'model' | 'systemPrompt' | 'skills' | 'mcpServers' | 'plugins'>> & { probationDays?: number }

export const orgActions = {
  orgChart: {
    /** Live: `orgChart/getChart`. Archived circles are included (`archivedAt`). */
    getChart: () => R('orgChart.getChart', () => ({ circles: here(s().c.circles), roles: here(s().c.roles), assignments: s().c.assignments.filter((a) => !a.endedAt) })),
    /** Live (optional method): `orgChart/createCircle`. */
    createCircle: (a: { name: Text; purpose: Text; parentId?: Id; domains?: Text[] }) => W('orgChart.createCircle', () => store.insert('circles', { ...base('c'), spaceId: spaceId(), name: a.name, purpose: a.purpose, domains: a.domains ?? [], ...(a.parentId ? { parentId: a.parentId } : {}) } as Circle, 'circle', L('Created a circle', '创建了圈子'))),
    /** be-gap: no update Remote for circles. Pass `expectedRevision` for the conflict check. */
    updateCircle: (id: Id, patch: Partial<Pick<Circle, 'name' | 'purpose' | 'domains' | 'parentId'>>, expectedRevision?: number) => W('orgChart.updateCircle', () => {
      const cur = store.get('circles', id)
      if (!cur) throw new RemoteError('error', 'Circle not found')
      patchNeedsRevision(cur, expectedRevision)
      return store.update('circles', id, patch, 'circle', L('Edited the circle', '编辑了圈子'))
    }),
    /** be-gap: archive a circle that has no holders and no active sub-circles. */
    archiveCircle: (id: Id) => W('orgChart.archiveCircle', () => {
      const roles = s().c.roles.filter((r) => r.circleId === id && !r.deletedAt)
      if (roles.some((r) => activeAssignment(r.id))) throw new RemoteError('error', 'Circle still has holders')
      return store.archive('circles', id, 'circle')
    }),
    restoreCircle: (id: Id) => W('orgChart.restoreCircle', () => { store.restore('circles', id, 'circle') }),
    /** ui-gap: service `createRole` exists, no Remote. */
    createRole: (a: { circleId: Id; name: Text; purpose: Text; kind?: Role['kind'] }) => W('orgChart.createRole', () => store.insert('roles', { ...base('ro'), spaceId: spaceId(), circleId: a.circleId, name: a.name, purpose: a.purpose, kind: a.kind ?? 'standing' } as Role, 'role', L('Added a role', '添加了岗位'))),
    /** be-gap. */
    updateRole: (id: Id, patch: Partial<Pick<Role, 'name' | 'purpose' | 'kind' | 'circleId'>>, expectedRevision?: number) => W('orgChart.updateRole', () => {
      const cur = store.get('roles', id)
      if (!cur) throw new RemoteError('error', 'Role not found')
      patchNeedsRevision(cur, expectedRevision)
      return store.update('roles', id, patch, 'role', L('Edited the role', '编辑了岗位'))
    }),
    /** ui-gap: service `assign` exists, no Remote. */
    assign: (roleId: Id, holderId: Id, kind: 'human' | 'agent') => W('orgChart.assign', () => {
      if (activeAssignment(roleId)) throw new RemoteError('error', 'Role already has a holder')
      return store.insert('assignments', { ...base('as'), roleId, holderId, holderKind: kind, since: now(), autonomy: kind === 'agent' ? 'ask' : 'auto' } as Assignment, 'assignment', L('Assigned a holder', '指派了任职者'))
    }),
    /** ui-gap: service `endAssignment`; the role becomes a vacancy. */
    endAssignment: (id: Id) => W('orgChart.endAssignment', () => store.update('assignments', id, { endedAt: now() }, 'assignment', L('Ended the assignment', '结束了任职'))),
    /** ui-gap: service `handoffAssignment`. */
    handoffAssignment: (id: Id, toId: Id, kind: 'human' | 'agent') => W('orgChart.handoffAssignment', () => {
      const cur = store.get('assignments', id)
      if (!cur) throw new RemoteError('error', 'Assignment not found')
      store.update('assignments', id, { endedAt: now() }, 'assignment', L('Handed off', '已交接'))
      return store.insert('assignments', { ...base('as'), roleId: cur.roleId, holderId: toId, holderKind: kind, since: now(), autonomy: cur.autonomy } as Assignment, 'assignment', L('Took over the role', '接手了岗位'))
    }),
    /** be-gap: set a holder's autonomy level on the assignment. */
    setAutonomy: (id: Id, level: Assignment['autonomy']) => W('orgChart.setAutonomy', () => store.update('assignments', id, { autonomy: level }, 'assignment', L('Changed autonomy', '调整了自主程度'))),
  },

  workforcePage: {
    listRequisitions: (state?: Requisition['state']) => R('workforcePage.listRequisitions', () => here(s().c.requisitions).filter((r) => !state || r.state === state)),
    /** Live: `workforcePage/createRequisition`; `probationDays` and `roleId` are proposed fields. */
    createRequisition: (a: RequisitionInput) => W('workforcePage.createRequisition', () => {
      const { probationDays, roleId, ...rest } = a
      const r = store.insert('requisitions', { ...base('rq'), spaceId: spaceId(), ...rest, requesterId: me(), state: 'pending' } as Requisition, 'requisition', L('Opened a requisition', '提交了需求单'))
      setOrg((o) => ({ ...o, requisitionExtra: { ...o.requisitionExtra, [r.id]: { probationDays: probationDays ?? 30, ...(roleId ? { roleId } : {}) } } }))
      postInbox('requisition', L(`Hire: ${typeof r.roleName === 'string' ? r.roleName : r.roleName.en}`, `招聘：${typeof r.roleName === 'string' ? r.roleName : r.roleName.zh}`), L(`Requested by you, budget $${r.budget} / month.`, `由你提交，预算每月 ${r.budget} 美元。`), me(), { type: 'requisition', id: r.id })
      return r
    }),
    /** ui-gap: service `reviseRequisition` (pending only); the decision carries the reviewed revision. */
    reviseRequisition: (id: Id, patch: RequisitionPatch, expectedRevision?: number) => W('workforcePage.reviseRequisition', () => {
      const cur = store.get('requisitions', id)
      if (!cur) throw new RemoteError('error', 'Requisition not found')
      if (cur.state !== 'pending') throw new RemoteError('error', 'Only pending requisitions can be revised')
      patchNeedsRevision(cur, expectedRevision)
      const { probationDays, ...rest } = patch
      if (probationDays != null) setOrg((o) => ({ ...o, requisitionExtra: { ...o.requisitionExtra, [id]: { ...o.requisitionExtra[id], probationDays } } }))
      return store.update('requisitions', id, rest, 'requisition', L('Revised the requisition', '修订了需求单'), { verb: 'revised' })
    }),
    /** ui-gap: requester withdraws a pending requisition. */
    cancelRequisition: (id: Id) => W('workforcePage.cancelRequisition', () => { const r = store.update('requisitions', id, { state: 'cancelled' }, 'requisition', L('Withdrew the requisition', '撤回了需求单')); closeInbox('requisition', id, 'done'); return r }),
    /** Live: `decideRequisition`. Approval creates the role when needed, the agent in `assembly` and its assignment. */
    decideRequisition: (id: Id, approve: boolean, note?: Text, reviewedRevision?: number) => W('workforcePage.decideRequisition', () => {
      const cur = store.get('requisitions', id)
      if (!cur) throw new RemoteError('error', 'Requisition not found')
      patchNeedsRevision(cur, reviewedRevision)
      const r = store.update('requisitions', id, { state: approve ? 'assembling' : 'rejected', ...(note ? { decisionNote: note } : {}) }, 'requisition', approve ? L('Approved the requisition', '批准了需求单') : L('Rejected the requisition', '驳回了需求单'), { verb: 'decided' })
      closeInbox('requisition', id, approve ? 'approved' : 'rejected')
      if (!approve) return r
      const extra = getOrg().requisitionExtra[id]
      let roleId = extra?.roleId
      if (!roleId || !roleOf(roleId)) {
        roleId = store.nextId('ro')
        store.insert('roles', { ...base('ro'), id: roleId, spaceId: spaceId(), circleId: r.circleId, name: r.roleName, purpose: r.purpose, kind: r.kind } as Role, 'role', L('Added a role', '添加了岗位'))
      }
      const resId = store.nextId('a')
      const res: Resident = { ...base('a'), id: resId, spaceId: spaceId(), name: pickAgentName(), model: r.model ?? 'DeepSeek-V4.1', roleId, circleId: r.circleId, state: 'assembly', hue: Math.round(Math.random() * 360), charter: { text: r.purpose, version: 1, status: 'approved' }, ...(r.systemPrompt !== undefined ? { systemPrompt: r.systemPrompt } : {}), ...(r.skills !== undefined ? { skills: r.skills } : {}), ...(r.mcpServers !== undefined ? { mcpServers: r.mcpServers } : {}), ...(r.plugins !== undefined ? { plugins: r.plugins } : {}), duties: r.duties.map((d) => ({ id: store.nextId('d'), title: d, cadence: L('On demand', '按需') })), autonomy: [{ capability: 'space.read', level: 'auto' }, { capability: 'space.write', level: r.autonomy }, { capability: 'shell.run', level: 'ask' }, { capability: 'spend', level: 'ask', cap: '$30 / day' }], facts: [], stats: { tasksDone: 0, cost: 0, uptime: 100, accept: 0 }, heartbeatAt: now(), budget: r.budget, paused: false }
      store.insert('residents', res, 'resident', L('Started assembly', '开始组建'))
      if (!activeAssignment(roleId)) store.insert('assignments', { ...base('as'), roleId, holderId: resId, holderKind: 'agent', since: now(), autonomy: r.autonomy } as Assignment, 'assignment', L('Assigned a holder', '指派了任职者'))
      setOrg((o) => ({ ...o, assembly: { ...o.assembly, [resId]: { residentId: resId, startedAt: now(), state: 'running', steps: ASSEMBLY_STEPS, done: 0 } }, requisitionExtra: { ...o.requisitionExtra, [id]: { ...(o.requisitionExtra[id] ?? { probationDays: 30 }), roleId } } }))
      ensureAssemblyTicker()
      return r
    }),
    /** Live in spirit: re-run a failed assembly (Host `assemble`). */
    retryAssembly: (residentId: Id) => W('workforcePage.retryAssembly', () => {
      const run = getOrg().assembly[residentId]
      if (!run) throw new RemoteError('error', 'No assembly run')
      const { failedReason: _drop, ...rest } = run
      void _drop
      setOrg((o) => ({ ...o, assembly: { ...o.assembly, [residentId]: { ...rest, state: 'running', startedAt: now() - run.done * ASSEMBLY_STEP_MS } } }))
      ensureAssemblyTicker()
    }),
    listResidents: () => R('workforcePage.listResidents', () => here(s().c.residents).filter((r) => r.state !== 'archived')),
    listArchived: () => R('workforcePage.listArchived', () => here(s().c.residents).filter((r) => r.state === 'archived')),
    /** ui-gap: services `completeProbation`, `startImprovement`, `review`; `end` starts an offboarding proposal. */
    decideProbation: (residentId: Id, decision: 'pass' | 'extend' | 'improve' | 'end', opts: { note?: Text; days?: number } = {}) => W('workforcePage.decideProbation', () => {
      const res = store.get('residents', residentId)
      if (!res) throw new RemoteError('error', 'Resident not found')
      const rec = { id: store.nextId('pd'), residentId, at: now(), byId: me(), decision, ...(opts.note ? { note: opts.note } : {}), ...(opts.days ? { days: opts.days } : {}) }
      setOrg((o) => ({ ...o, probationLog: [rec, ...o.probationLog] }))
      if (decision === 'pass') store.update('residents', residentId, { state: 'active' }, 'resident', L('Passed probation', '通过试用期'), { verb: 'decided' })
      else if (decision === 'extend' && res.probation) store.update('residents', residentId, { probation: { ...res.probation, total: res.probation.total + (opts.days ?? 14), decisionDueAt: now() + (opts.days ?? 14) * D } }, 'resident', L('Extended probation', '延长试用期'), { verb: 'decided' })
      else if (decision === 'improve') {
        store.update('residents', residentId, { state: 'improvement' }, 'resident', L('Started an improvement plan', '开始改进计划'), { verb: 'decided' })
        setOrg((o) => ({ ...o, improvement: { ...o.improvement, [residentId]: { goal: opts.note ?? L('Raise scores above the bar within 30 days.', '30 天内把各项得分提升到合格线以上。'), startedAt: now(), until: now() + 30 * D } } }))
      } else if (decision === 'end') return startOffboardingNow(residentId, opts.note ?? L('Ended after probation review.', '试用期评审后终止。'), undefined)
      return res
    }),
    /** ui-gap: services `startImprovement` outcome (`wake`): finish an improvement plan as pass or end. */
    decideImprovement: (residentId: Id, decision: 'pass' | 'end', note?: Text) => W('workforcePage.decideImprovement', () => {
      if (decision === 'pass') return store.update('residents', residentId, { state: 'active' }, 'resident', L('Improvement plan passed', '改进计划达标'), { verb: 'decided' })
      return startOffboardingNow(residentId, note ?? L('Did not meet the improvement plan.', '未达到改进计划要求。'), undefined)
    }),
    previewOffboarding: (residentId: Id) => R('workforcePage.previewOffboarding', () => ({
      openTasks: s().c.tasks.filter((t) => t.assigneeId === residentId && !['done', 'cancelled'].includes(t.status) && !t.deletedAt).length,
      duties: store.get('residents', residentId)?.duties.length ?? 0,
      automations: s().c.automations.filter((a) => a.whoId === residentId).length,
      roles: s().c.assignments.filter((a) => a.holderId === residentId && !a.endedAt).length,
      threads: (getOrg().threads[residentId] ?? []).filter((x) => x.status !== 'idle').length,
    })),
    /** Live: `startOffboarding` (preview, reason, handoff, then an owner proposal). */
    startOffboarding: (residentId: Id, reason: Text, handoffToId?: Id, reasonKind?: OffboardingExtra['reasonKind']) => W('workforcePage.startOffboarding', () => startOffboardingNow(residentId, reason, handoffToId, reasonKind)),
    /** Live: `resumeOffboarding` after a failure or a stalled Host. */
    resumeOffboarding: (id: Id) => W('workforcePage.resumeOffboarding', () => {
      runOffboarding(id)
      const o = store.update('offboardings', id, { state: 'executing' }, 'offboarding', L('Resumed', '已继续'))
      setOrg((x) => { const { failedStepId: _f, outcome: _o, ...keep } = x.offboardingExtra[id] ?? {}; void _f; void _o; return { ...x, offboardingExtra: { ...x.offboardingExtra, [id]: keep } } })
      return o
    }),
    /** Live: `decideProposal` for an offboarding or a rehire proposal. Approving an offboarding starts execution. */
    decideProposal: (id: Id, approve: boolean) => W('workforcePage.decideProposal', () => {
      const o = store.get('offboardings', id)
      if (o) {
        if (!approve) {
          store.update('residents', o.residentId, { state: 'active' }, 'resident', L('Offboarding cancelled', '取消下线'))
          setOrg((x) => ({ ...x, offboardingExtra: { ...x.offboardingExtra, [id]: { ...x.offboardingExtra[id], outcome: 'rejected', decidedAt: now() } } }))
          closeInbox('offboarding', id, 'rejected')
          return store.update('offboardings', id, { state: 'failed' }, 'offboarding', L('Rejected', '已驳回'))
        }
        runOffboarding(id)
        const r = store.update('offboardings', id, { state: 'executing' }, 'offboarding', L('Approved, executing', '已批准，开始执行'), { verb: 'decided' })
        setOrg((x) => ({ ...x, offboardingExtra: { ...x.offboardingExtra, [id]: { ...x.offboardingExtra[id], decidedAt: now() } } }))
        return r
      }
      const rp = store.get('rehires', id)
      if (!rp) throw new RemoteError('error', 'Proposal not found')
      closeInbox('rehire', id, approve ? 'approved' : 'rejected')
      if (approve) {
        const res = store.get('residents', rp.residentId)
        store.restore('residents', rp.residentId, 'resident')
        store.update('residents', rp.residentId, { state: 'probation', probation: { day: 0, total: 14, decisionDueAt: now() + 14 * D, scorecard: [], hiddenTests: { pass: 0, total: 18 } } }, 'resident', L('Rehired on probation', '重新聘用并进入试用期'), { verb: 'decided' })
        if (res && !activeAssignment(res.roleId) && roleOf(res.roleId)) store.insert('assignments', { ...base('as'), roleId: res.roleId, holderId: res.id, holderKind: 'agent', since: now(), autonomy: 'ask' } as Assignment, 'assignment', L('Assigned a holder', '指派了任职者'))
      }
      return store.update('rehires', id, { state: approve ? 'approved' : 'rejected' }, 'rehire', L('Decided', '已决定'))
    }),
    /** Live: `proposeRehire`. */
    proposeRehire: (residentId: Id, note: Text) => W('workforcePage.proposeRehire', () => {
      if (s().c.rehires.some((x) => x.residentId === residentId && x.state === 'pending')) throw new RemoteError('error', 'A rehire proposal is already open')
      const r = store.insert('rehires', { ...base('rh'), residentId, state: 'pending', note } as RehireProposal, 'rehire', L('Proposed a rehire', '提议重新聘用'))
      const res = store.get('residents', residentId)
      postInbox('proposal', L(`Rehire ${res ? (typeof res.name === 'string' ? res.name : res.name.en) : ''}`, `重新聘用${res ? (typeof res.name === 'string' ? res.name : res.name.zh) : ''}`), note, me(), { type: 'rehire', id: r.id })
      return r
    }),
  },

  residentProfile: {
    getProfile: (id: Id) => R('residentProfile.getProfile', () => { const r = store.get('residents', id); if (!r) throw new RemoteError('error', 'Resident not found'); return r }),
    listFacts: (id: Id) => R('residentProfile.listFacts', () => store.get('residents', id)?.facts ?? []),
    correctFact: (id: Id, factId: Id, text: Text) => W('residentProfile.correctFact', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      return store.update('residents', id, { facts: r.facts.map((f) => (f.id === factId ? { ...f, text, corrected: true } : f)) }, 'resident', L('Corrected a memory fact', '更正了一条记忆'))
    }),
    /** Live: `draftCharter`. The proposal waits for approval; the approved charter does not change until then. */
    draftCharter: (id: Id, text: Text, note?: Text) => W('residentProfile.draftCharter', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      const open = getOrg().charterProposals.find((p) => p.residentId === id && p.status === 'pending')
      const proposal: CharterProposal = { id: store.nextId('cp'), residentId: id, text, baseVersion: r.charter.version, status: 'pending', at: now(), byId: me(), ...(note ? { note } : {}) }
      setOrg((o) => ({ ...o, charterProposals: [proposal, ...o.charterProposals.map((p) => (p === open ? { ...p, status: 'rejected' as const, decidedAt: now() } : p))] }))
      if (!open) postInbox('draft', L(`Charter update for ${typeof r.name === 'string' ? r.name : r.name.en}`, `${typeof r.name === 'string' ? r.name : r.name.zh} 的章程更新`), L('A new charter draft needs approval.', '有一份新的章程草稿等待批准。'), me(), { type: 'resident', id })
      store.log('proposed', 'resident', r, L('Proposed a charter change', '提出了章程修改'))
      return proposal
    }),
    /** ui-gap: `applyCharterProposal` has no Remote. Approval bumps the charter version. */
    decideCharter: (id: Id, proposalId: Id, approve: boolean, reviewedBaseVersion?: number) => W('residentProfile.decideCharter', () => {
      const r = store.get('residents', id)
      const p = getOrg().charterProposals.find((x) => x.id === proposalId)
      if (!r || !p) throw new RemoteError('error', 'Proposal not found')
      if (approve && reviewedBaseVersion != null && reviewedBaseVersion !== r.charter.version) throw new RemoteError('conflict', 'Charter changed since the draft', r)
      setOrg((o) => ({ ...o, charterProposals: o.charterProposals.map((x) => (x.id === proposalId ? { ...x, status: approve ? 'approved' as const : 'rejected' as const, decidedAt: now() } : x)) }))
      closeInbox('resident', id, approve ? 'approved' : 'rejected')
      if (!approve) return r
      const prior = charterHistoryOf(r)
      const version = r.charter.version + 1
      setOrg((o) => ({ ...o, charterVersions: { ...o.charterVersions, [id]: [{ version, text: p.text, at: now(), byId: me(), summary: p.note ?? L('Approved charter change', '批准的章程修改') }, ...(o.charterVersions[id] ?? prior)] } }))
      return store.update('residents', id, { charter: { text: p.text, version, status: 'approved' } }, 'resident', L('Approved a charter change', '批准了章程修改'), { verb: 'decided' })
    }),
    /** be-gap: pause or resume the agent's duties. */
    setPaused: (id: Id, paused: boolean) => W('residentProfile.setPaused', () => store.update('residents', id, { paused }, 'resident', paused ? L('Paused', '已暂停') : L('Resumed', '已恢复'))),
    /** be-gap: change one autonomy row. */
    setAutonomy: (id: Id, capability: string, level: 'ask' | 'notify' | 'auto') => W('residentProfile.setAutonomy', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      return store.update('residents', id, { autonomy: r.autonomy.map((a) => (a.capability === capability ? { ...a, level } : a)) }, 'resident', L('Changed autonomy', '调整了自主程度'))
    }),
    /** be-gap: monthly budget cap. */
    setBudget: (id: Id, budget: number) => W('residentProfile.setBudget', () => store.update('residents', id, { budget }, 'resident', L('Changed the budget', '调整了预算'))),
    /** be-gap: add or remove a duty. */
    addDuty: (id: Id, title: Text, cadence: Text) => W('residentProfile.addDuty', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      return store.update('residents', id, { duties: [...r.duties, { id: store.nextId('d'), title, cadence }] }, 'resident', L('Added a duty', '添加了职责'))
    }),
    removeDuty: (id: Id, dutyId: Id) => W('residentProfile.removeDuty', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      return store.update('residents', id, { duties: r.duties.filter((d) => d.id !== dutyId) }, 'resident', L('Removed a duty', '移除了职责'))
    }),
    /** Full agent configuration: model, system prompt, skills, MCP servers, and capability plugins. */
    updateCapabilities: (id: Id, patch: Partial<AgentCapabilities>) => W('residentProfile.updateCapabilities', () => {
      const r = store.get('residents', id)
      if (!r) throw new RemoteError('error', 'Resident not found')
      return store.update('residents', id, patch, 'resident', L('Updated agent configuration', '更新了智能体配置'))
    }),
  },
}

function startOffboardingNow(residentId: Id, reason: Text, handoffToId: Id | undefined, reasonKind?: OffboardingExtra['reasonKind']): Offboarding {
  const res = store.get('residents', residentId)
  if (!res) throw new RemoteError('error', 'Resident not found')
  const o: Offboarding = { ...base('ob'), residentId, reason, state: 'proposal', steps: [
    { id: 's1', title: L('Hand over duties', '交接职责'), done: false }, { id: 's2', title: L('Reassign open tasks', '重新分配未完成任务'), done: false },
    { id: 's3', title: L('Revoke tool access', '撤销工具访问权限'), done: false }, { id: 's4', title: L('Archive memory and charter', '归档记忆与章程'), done: false },
  ], ...(handoffToId ? { handoffToId } : {}) }
  store.update('residents', residentId, { state: 'offboarding' }, 'resident', L('Started offboarding', '开始下线流程'))
  const ins = store.insert('offboardings', o, 'offboarding', L('Proposed offboarding', '提出下线方案'))
  if (reasonKind) setOrg((x) => ({ ...x, offboardingExtra: { ...x.offboardingExtra, [ins.id]: { reasonKind } } }))
  const name = typeof res.name === 'string' ? { en: res.name, zh: res.name } : res.name
  postInbox('proposal', L(`Offboard ${name.en}`, `下线${name.zh}`), reason, me(), { type: 'offboarding', id: ins.id })
  return ins
}

/** Charter versions of a resident: recorded approvals, or a synthesized history from the current charter. */
export function charterHistoryOf(r: Resident): CharterVersion[] {
  const stored = getOrg().charterVersions[r.id]
  if (stored) return stored
  const text = typeof r.charter.text === 'string' ? { en: r.charter.text, zh: r.charter.text } : r.charter.text
  const cut = (t: string, n: number): string => { const parts = t.match(/[^.。]+[.。]?/g) ?? [t]; return parts.slice(0, Math.max(1, Math.min(parts.length - (r.charter.version - n), parts.length))).join('').trim() }
  const out: CharterVersion[] = []
  for (let v = r.charter.version; v >= 1; v--) {
    out.push({ version: v, text: v === r.charter.version ? r.charter.text : L(cut(text.en, v), cut(text.zh, v)), at: r.createdAt + (v - 1) * 9 * D, byId: v === 1 ? 'm-lin' : 'm-lin', summary: v === 1 ? L('Initial charter', '初始章程') : L('Approved charter change', '批准的章程修改') })
  }
  return out
}

/** Deferred: core -> seed -> org -> core is an import cycle, so `store` is not initialised while this module evaluates. */
queueMicrotask(resumeOrgRuns)
export type OrgActions = typeof orgActions
