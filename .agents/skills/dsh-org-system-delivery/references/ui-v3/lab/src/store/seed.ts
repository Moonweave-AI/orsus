/** Seed data for the demo Space "月织科技 / Moonloom Labs". Timestamps are relative to `now`. */
import type * as T from './types.ts'
import { seedPersonal } from './domains/personalSeed.ts'
import { extendOrgSeed } from './domains/org.ts'

const L = (en: string, zh: string): T.Loc => ({ en, zh })
const H = 3600_000
const D = 24 * H
export const SEED_VERSION = 11
const SPACE = 'sp-moonloom'

function day(now: number, off: number): string { return new Date(now + off * D).toISOString().slice(0, 10) }

export function emptyCollections(): T.Collections {
  return { spaces: [], members: [], pages: [], projects: [], tasks: [], sessions: [], workspaces: [], channels: [], messages: [], inbox: [], circles: [], roles: [], assignments: [], residents: [], requisitions: [], offboardings: [], rehires: [], objectives: [], automations: [], automationRuns: [], stories: [], dashboards: [], plugins: [], blocks: [] }
}
export const DEFAULT_SETTINGS: T.Settings = { defaultPermission: 'workspace-write', fontSize: 14, notifications: true, weekStartsOn: 1, defaultModel: 'DeepSeek-V4.1-Flash' }

/** State for the first-run flows: no account, no Space. */
export function firstRunState(): T.State {
  return { v: SEED_VERSION, account: null, currentSpaceId: null, meId: 'm-lin', settings: DEFAULT_SETTINGS, c: { ...emptyCollections(), plugins: seedPlugins(Date.now()) }, revisions: {}, activity: [], seq: 1000 }
}

function base(id: string, now: number, ageH = 24 * 30): T.Base { return { id, createdAt: now - ageH * H, updatedAt: now - ageH * H, revision: 1 } }

function seedPlugins(now: number): T.Plugin[] {
  const p = (id: string, name: string, en: string, zh: string, kind: T.Plugin['kind'], enabled: boolean, version: string, author: string): T.Plugin => ({ ...base('pl-' + id, now), name, desc: L(en, zh), kind, enabled, version, author })
  return [
    p('shell', 'Shell', 'Run commands in a sandboxed shell.', '在沙箱中运行命令。', 'builtin', true, '1.4.0', 'Cantilune'),
    p('loop', 'Agent loop', 'Turn limits, retries and loop guards.', '轮次上限、重试与循环保护。', 'builtin', true, '1.4.0', 'Cantilune'),
    p('subagent', 'Subagents', 'Delegate work to focused child agents.', '把工作委派给专注的子智能体。', 'builtin', true, '1.2.1', 'Cantilune'),
    p('web', 'Web search', 'Search and fetch pages with citations.', '联网搜索并引用来源。', 'builtin', true, '1.1.0', 'Cantilune'),
    p('feed', 'Feed', 'Follow 485 sources in one place.', '在一个地方关注 485 个信息源。', 'builtin', true, '0.9.2', 'Cantilune'),
    p('space', 'Space & projects', 'Pages, projects, tasks and people.', '页面、项目、任务与成员。', 'builtin', true, '2.0.0', 'Cantilune'),
    p('github', 'GitHub', 'Read issues and pull requests, open reviews.', '读取议题与 PR，发起评审。', 'market', true, '0.7.3', 'Moonloom'),
    p('linear', 'Linear sync', 'Two-way sync between tasks and Linear issues.', '任务与 Linear 议题双向同步。', 'market', false, '0.4.0', 'Community'),
    p('slack', 'Slack bridge', 'Mirror Space channels to Slack.', '把 Space 频道镜像到 Slack。', 'market', false, '1.0.2', 'Community'),
    p('stripe', 'Stripe reader', 'Read-only payouts and invoices for finance agents.', '为财务智能体提供只读的结算与发票。', 'market', true, '0.3.1', 'Moonloom'),
    p('voice', 'Voice input', 'Dictate prompts with on-device speech.', '用设备端语音听写提示词。', 'market', false, '0.2.0', 'Community'),
    p('notion', 'Notion import', 'Import pages and databases from Notion.', '从 Notion 导入页面与数据库。', 'market', false, '0.5.0', 'Community'),
  ]
}

export function seedState(now = Date.now()): T.State {
  const c = emptyCollections()
  const b = (id: string, ageH?: number) => base(id, now, ageH)

  const account: T.Account = { id: 'acc-lin', name: 'Lin Zhou', email: 'lin@moonloom.dev', handle: '@linzhou', hue: 255, plan: 'Team', credit: 182.4, used: 6420, limit: 10000, resetsInDays: 23, provider: 'password' }

  c.spaces = [
    { ...b(SPACE, 24 * 200), name: L('Moonloom Labs', '月织科技'), purpose: L('Ship Atlas 2.0 with a mixed team of people and agents.', '由人与智能体混合组成的团队，交付 Atlas 2.0。'), icon: '月', accent: 'indigo', mounts: [{ id: 'mt-1', path: '~/code/atlas', synced: true }, { id: 'mt-2', path: '~/docs/research', synced: false }], ownerId: 'm-lin', plan: 'Team' },
    { ...b('sp-sandbox', 24 * 40), name: L('Personal sandbox', '个人沙盒'), purpose: L('Scratch space for experiments.', '用于试验的草稿空间。'), icon: 'P', accent: 'teal', mounts: [], ownerId: 'm-lin', plan: 'Free' },
  ]

  const mem = (id: string, en: string, zh: string, email: string, titleEn: string, titleZh: string, role: T.MemberRole, hue: number, seen: number, invited?: number): T.Member => ({ ...b(id, 24 * 150), spaceId: SPACE, name: L(en, zh), email, title: L(titleEn, titleZh), role, hue, lastSeenAt: now - seen * H, ...(invited != null ? { invitedAt: now - invited * H } : {}) })
  c.members = [
    mem('m-lin', 'Lin Zhou', '林舟', 'lin@moonloom.dev', 'Founder', '创始人', 'owner', 255, 0),
    mem('m-mei', 'Mei Suo', '苏梅', 'mei@moonloom.dev', 'Design lead', '设计负责人', 'admin', 330, 2),
    mem('m-alex', 'Alex Chen', '陈亚历', 'alex@moonloom.dev', 'Tech lead', '技术负责人', 'admin', 200, 1),
    mem('m-priya', 'Priya Nair', '普丽娅', 'priya@moonloom.dev', 'Growth lead', '增长负责人', 'member', 30, 5),
    mem('m-tomas', 'Tomás Reyes', '雷托马', 'tomas@moonloom.dev', 'Operations', '运营经理', 'member', 150, 26),
    mem('m-yeqing', 'Ye Qing', '叶青', 'yeqing@moonloom.dev', 'Contractor', '外聘顾问', 'guest', 90, 24 * 9, 30),
  ]

  // ---------- org ----------
  const circ = (id: string, en: string, zh: string, pEn: string, pZh: string, domains: T.Text[]): T.Circle => ({ ...b(id, 24 * 120), spaceId: SPACE, name: L(en, zh), purpose: L(pEn, pZh), domains })
  c.circles = [
    circ('c-product', 'Product', '产品', 'Understand customers and decide what to build.', '理解客户，决定要做什么。', [L('Roadmap', '路线图'), L('Research', '研究')]),
    circ('c-eng', 'Engineering', '工程', 'Build and ship reliable software.', '构建并可靠地交付软件。', [L('Codebase', '代码库'), L('Releases', '发布')]),
    circ('c-growth', 'Growth', '增长', 'Reach and convert the right people.', '触达并转化合适的人群。', [L('Website', '官网'), L('Content', '内容')]),
    circ('c-ops', 'Operations', '运营', 'Keep the company running, compliant and solvent.', '让公司稳健、合规、有现金流地运转。', [L('Finance', '财务'), L('Support', '客服')]),
  ]
  const role = (id: string, circleId: string, en: string, zh: string, pEn: string, pZh: string, kind: 'standing' | 'temporary' = 'standing'): T.Role => ({ ...b(id, 24 * 100), spaceId: SPACE, circleId, name: L(en, zh), purpose: L(pEn, pZh), kind })
  c.roles = [
    role('ro-founder', 'c-product', 'Founder & product lead', '创始人与产品负责人', 'Set direction and own the roadmap.', '制定方向并负责路线图。'),
    role('ro-design', 'c-product', 'Design lead', '设计负责人', 'Own the product experience and design system.', '负责产品体验与设计系统。'),
    role('ro-research', 'c-product', 'Research analyst', '研究分析师', 'Turn interviews and data into decisions.', '把访谈与数据转化为决策。'),
    role('ro-tech', 'c-eng', 'Tech lead', '技术负责人', 'Own architecture and engineering quality.', '负责架构与工程质量。'),
    role('ro-release', 'c-eng', 'Release engineer', '发布工程师', 'Cut builds, run checks, keep releases boring.', '出包、跑检查，让发布平淡无奇。'),
    role('ro-qa', 'c-eng', 'QA engineer', '测试工程师', 'Find regressions before customers do.', '赶在客户之前发现回归。'),
    role('ro-growth', 'c-growth', 'Growth lead', '增长负责人', 'Own acquisition and activation.', '负责获客与激活。'),
    role('ro-writer', 'c-growth', 'Content writer', '内容写手', 'Write docs, posts and release notes.', '撰写文档、文章与发布说明。'),
    role('ro-community', 'c-growth', 'Community manager', '社区经理', 'Host the community and relay feedback.', '运营社区并转达反馈。'),
    role('ro-ops', 'c-ops', 'Operations manager', '运营经理', 'Own compliance, vendors and people ops.', '负责合规、供应商与人事运营。'),
    role('ro-finance', 'c-ops', 'Finance analyst', '财务分析师', 'Close the books and forecast cash.', '关账并预测现金流。'),
    role('ro-support', 'c-ops', 'Support triage', '客服分诊', 'Sort the support queue and escalate well.', '整理客服队列并妥善升级。'),
  ]
  const asg = (id: string, roleId: string, holderId: string, kind: 'human' | 'agent', autonomy: 'ask' | 'notify' | 'auto', since = 24 * 80): T.Assignment => ({ ...b(id, since), roleId, holderId, holderKind: kind, since: now - since * H, autonomy })
  c.assignments = [
    asg('as-1', 'ro-founder', 'm-lin', 'human', 'auto'), asg('as-2', 'ro-design', 'm-mei', 'human', 'auto'), asg('as-3', 'ro-research', 'a-weft', 'agent', 'notify'),
    asg('as-4', 'ro-tech', 'm-alex', 'human', 'auto'), asg('as-5', 'ro-release', 'a-warp', 'agent', 'notify'), asg('as-6', 'ro-growth', 'm-priya', 'human', 'auto'),
    asg('as-7', 'ro-writer', 'a-spindle', 'agent', 'ask', 24 * 70), asg('as-8', 'ro-ops', 'm-tomas', 'human', 'auto'), asg('as-9', 'ro-finance', 'a-bobbin', 'agent', 'ask', 24 * 55),
    asg('as-10', 'ro-support', 'a-shuttle', 'agent', 'ask', 24 * 12),
  ]

  const duty = (id: string, en: string, zh: string, ce: string, cz: string): T.Duty => ({ id, title: L(en, zh), cadence: L(ce, cz) })
  const fact = (id: string, en: string, zh: string, se: string, sz: string, ageH: number): T.Fact => ({ id, text: L(en, zh), source: L(se, sz), at: now - ageH * H })
  const res = (id: string, en: string, zh: string, roleId: string, circleId: string, state: T.ResidentState, hue: number, charterEn: string, charterZh: string, extra: Partial<T.Resident>): T.Resident => ({
    ...b(id, 24 * 60), spaceId: SPACE, name: L(en, zh), model: 'DeepSeek-V4.1', roleId, circleId, state, hue,
    charter: { text: L(charterEn, charterZh), version: 3, status: 'approved' }, duties: [], autonomy: [
      { capability: 'space.read', level: 'auto' }, { capability: 'space.write', level: 'notify' }, { capability: 'shell.run', level: 'ask' }, { capability: 'spend', level: 'ask', cap: '$50 / day' },
    ], facts: [], stats: { tasksDone: 0, cost: 0, uptime: 99, accept: 90 }, heartbeatAt: now - 0.2 * H, budget: 200, paused: false, ...extra,
  })
  c.residents = [
    res('a-weft', 'Weft', '纬线', 'ro-research', 'c-product', 'active', 285, 'Weft turns raw research into decisions the team can act on. It cites sources, flags weak evidence and never contacts customers on its own.', '纬线把原始研究转化为团队可行动的决策。它会标注来源、指出证据薄弱之处，且绝不自行联系客户。', {
      duties: [duty('d1', 'Weekly interview synthesis', '每周访谈综合', 'Mondays 09:00', '每周一 09:00'), duty('d2', 'Competitor price watch', '竞品价格监控', 'Daily', '每天')],
      facts: [fact('f1', 'Enterprise admins prefer SSO before invites.', '企业管理员希望先配置 SSO 再邀请成员。', 'Interview #7', '访谈 #7', 70), fact('f2', 'Churned users cite price after month 3.', '流失用户在第 3 个月后提到价格。', 'Survey draft', '问卷草稿', 40)],
      stats: { tasksDone: 64, cost: 118.2, uptime: 99.4, accept: 92 }, budget: 220,
    }),
    res('a-warp', 'Warp', '经线', 'ro-release', 'c-eng', 'active', 215, 'Warp cuts release builds and runs the checklist. It may push to release branches but never to main without approval.', '经线负责出包并执行发布清单。它可以推送发布分支，但未经批准绝不推送主干。', {
      duties: [duty('d1', 'Nightly build and smoke test', '每晚构建与冒烟测试', 'Daily 02:00', '每天 02:00'), duty('d2', 'Release candidate checklist', '发布候选清单', 'On demand', '按需')],
      facts: [fact('f1', 'Staging DB is reset every Sunday.', '预发数据库每周日重置。', 'Runbook', '运行手册', 100)],
      stats: { tasksDone: 112, cost: 201.7, uptime: 98.8, accept: 95 }, budget: 300,
    }),
    res('a-bobbin', 'Bobbin', '梭芯', 'ro-finance', 'c-ops', 'active', 160, 'Bobbin reconciles payouts and drafts the month-end close. It prepares entries; a human posts them.', '梭芯负责对账与月末关账草稿。它准备分录，由人来过账。', {
      duties: [duty('d1', 'Stripe payout reconciliation', 'Stripe 结算对账', 'Daily', '每天'), duty('d2', 'Month-end close draft', '月末关账草稿', 'Monthly, day 1', '每月 1 日')],
      facts: [fact('f1', 'Contractors are paid on the 5th.', '外包费用每月 5 日支付。', 'Policy page', '政策页面', 200)],
      stats: { tasksDone: 41, cost: 77.3, uptime: 99.9, accept: 97 }, budget: 150,
    }),
    res('a-shuttle', 'Shuttle', '飞梭', 'ro-support', 'c-ops', 'probation', 40, 'Shuttle sorts the support queue, drafts replies and escalates anything involving money or legal.', '飞梭负责整理客服队列、起草回复，并把涉及资金或法务的问题升级。', {
      duties: [duty('d1', 'Overnight queue triage', '夜间队列分诊', 'Daily 07:00', '每天 07:00')],
      facts: [fact('f1', 'Refund requests over $200 need a human.', '超过 200 美元的退款需要人工处理。', 'Manager note', '经理备注', 24 * 5)],
      probation: { day: 12, total: 30, decisionDueAt: now + 18 * D, scorecard: [{ label: L('Reply accuracy', '回复准确度'), value: 86 }, { label: L('Escalation quality', '升级质量'), value: 78 }, { label: L('Tone fit', '语气契合'), value: 91 }], hiddenTests: { pass: 14, total: 18 } },
      stats: { tasksDone: 23, cost: 19.6, uptime: 97.1, accept: 84 }, budget: 100, charter: { text: L('Shuttle sorts the support queue, drafts replies and escalates anything involving money or legal.', '飞梭负责整理客服队列、起草回复，并把涉及资金或法务的问题升级。'), version: 1, status: 'approved' },
    }),
    res('a-spindle', 'Spindle', '纱锭', 'ro-writer', 'c-growth', 'offboarding', 320, 'Spindle drafts posts, docs and release notes in the brand voice. A human edits before anything is published.', '纱锭以品牌口吻起草文章、文档与发布说明。发布前由人工编辑。', {
      duties: [duty('d1', 'Draft release notes', '起草发布说明', 'Per release', '每次发布'), duty('d2', 'Weekly blog draft', '每周博客草稿', 'Thursdays', '每周四')],
      facts: [fact('f1', 'Use “Atlas” not “the platform”.', '用 “Atlas”，不要说 “该平台”。', 'Style guide', '风格指南', 24 * 20)],
      stats: { tasksDone: 88, cost: 143.9, uptime: 96.2, accept: 71 }, budget: 160,
    }),
    res('a-loom', 'Loom', '织机', '', '', 'active', 260, 'Standalone research & code-prototyping agent available for ad-hoc work sessions, channels, and DMs without being bound to a fixed role.', '不绑定固定岗位的独立通用智能体，可随时参与临时编码原型、频道讨论与私聊协作。', {
      stats: { tasksDone: 19, cost: 28.4, uptime: 99.8, accept: 94 }, budget: 150,
    }),
  ]

  c.requisitions = [
    { ...b('rq-1', 30), spaceId: SPACE, roleName: L('QA engineer (agent)', '测试工程师（智能体）'), circleId: 'c-eng', purpose: L('Run regression suites before every release and file reproducible bugs.', '每次发布前运行回归测试，并提交可复现的缺陷。'), kind: 'standing', duties: [L('Run regression suite nightly', '每晚运行回归套件'), L('File bugs with repro steps', '提交带复现步骤的缺陷')], budget: 180, autonomy: 'ask', requesterId: 'm-alex', state: 'pending' },
    { ...b('rq-2', 24 * 9), spaceId: SPACE, roleName: L('Community helper', '社区助手'), circleId: 'c-growth', purpose: L('Answer common questions in the community forum.', '在社区论坛回答常见问题。'), kind: 'temporary', duties: [L('Answer FAQ threads', '回复常见问题帖')], budget: 60, autonomy: 'notify', requesterId: 'm-priya', state: 'rejected', decisionNote: L('Wait until docs are finished.', '等文档完成后再说。') },
    { ...b('rq-3', 24 * 14), spaceId: SPACE, roleName: L('Support triage', '客服分诊'), circleId: 'c-ops', purpose: L('Sort the support queue.', '整理客服队列。'), kind: 'standing', duties: [L('Overnight queue triage', '夜间队列分诊')], budget: 100, autonomy: 'ask', requesterId: 'm-tomas', state: 'approved' },
  ]
  c.offboardings = [{ ...b('ob-1', 30), residentId: 'a-spindle', reason: L('Content moves to a human writer; Spindle drafts needed heavy edits.', '内容改由人工撰写；纱锭的草稿需要大量修改。'), state: 'executing', handoffToId: 'm-priya', steps: [
    { id: 's1', title: L('Hand over duties to Priya Nair', '把职责交接给普丽娅'), done: true }, { id: 's2', title: L('Reassign open tasks', '重新分配未完成任务'), done: true },
    { id: 's3', title: L('Revoke tool access', '撤销工具访问权限'), done: false }, { id: 's4', title: L('Archive memory and charter', '归档记忆与章程'), done: false },
  ] }]
  c.rehires = []

  // ---------- projects ----------
  const proj = (id: string, key: string, en: string, zh: string, gEn: string, gZh: string, owner: string, members: string[], health: T.Health, ms: [string, string, number, boolean][]): T.Project => ({
    ...b(id, 24 * 60), spaceId: SPACE, key, name: L(en, zh), goal: L(gEn, gZh), ownerId: owner, memberIds: members, health, state: 'active',
    milestones: ms.map((m, i) => ({ id: `${id}-ms${i}`, title: L(m[0], m[1]), due: day(now, m[2]), done: m[3] })),
  })
  c.projects = [
    proj('p-atlas', 'ATL', 'Atlas 2.0 launch', 'Atlas 2.0 发布', 'Ship Atlas 2.0 to all customers by the end of the month.', '本月底前向全部客户发布 Atlas 2.0。', 'm-alex', ['m-lin', 'm-mei', 'a-warp', 'a-spindle'], 'at-risk', [['Release candidate', '发布候选版', 2, false], ['Public launch', '公开发布', 12, false], ['Beta feedback', '内测反馈', -10, true]]),
    proj('p-billing', 'BIL', 'Billing revamp', '计费系统重构', 'Move to usage-based billing without breaking invoices.', '迁移到按量计费，且不破坏发票。', 'm-alex', ['m-mei', 'a-bobbin', 'a-warp'], 'on-track', [['Invoice layout', '发票版式', 6, false], ['Proration live', '按比例计费上线', 20, false]]),
    proj('p-research', 'RSH', 'Customer research', '客户研究', 'Understand why onboarding stalls for enterprise admins.', '弄清企业管理员的引导为何停滞。', 'm-lin', ['m-priya', 'a-weft', 'a-shuttle'], 'on-track', [['Interview synthesis', '访谈综合', 3, false], ['Readout', '结论分享', 14, false]]),
    proj('p-ops', 'OPS', 'Q4 close & compliance', 'Q4 结账与合规', 'Close the quarter cleanly and finish SOC 2 evidence.', '干净利落地完成季度结账，并交付 SOC 2 证据。', 'm-tomas', ['m-lin', 'a-bobbin', 'a-shuttle'], 'off-track', [['SOC 2 evidence', 'SOC 2 证据', 5, false], ['Books closed', '账簿关闭', 9, false]]),
    proj('p-growth', 'GRW', 'Growth engine', '增长引擎', 'Double qualified signups from content and partners.', '通过内容与合作伙伴把合格注册翻倍。', 'm-priya', ['m-mei', 'a-spindle', 'a-weft'], 'on-track', [['Launch week calendar', '发布周日历', 4, false], ['Case study live', '案例上线', 15, false]]),
  ]

  // ---------- tasks ----------
  type TR = [string, string, string, T.TaskStatus, T.Priority, string | undefined, number | undefined]
  const rows: TR[] = [
    ['p-atlas', 'Finalize release notes', '完成发布说明', 'review', 'high', 'a-spindle', 2], ['p-atlas', 'Cut release candidate build', '构建发布候选版', 'doing', 'urgent', 'a-warp', 1],
    ['p-atlas', 'Smoke-test the upgrade path from 1.x', '测试从 1.x 的升级路径', 'todo', 'high', 'm-alex', 3], ['p-atlas', 'Migrate onboarding copy to the new tone', '把引导文案迁移到新语气', 'doing', 'medium', 'm-mei', 4],
    ['p-atlas', 'Publish the changelog page', '发布更新日志页面', 'todo', 'medium', 'a-spindle', 5], ['p-atlas', 'Fix the flaky export test', '修复不稳定的导出测试', 'done', 'medium', 'a-warp', -2],
    ['p-atlas', 'Record the launch walkthrough video', '录制发布演示视频', 'todo', 'low', 'm-priya', 9], ['p-atlas', 'Review the rollback runbook', '评审回滚预案', 'review', 'high', 'm-lin', 2],
    ['p-billing', 'Design the usage-based invoice layout', '设计按量计费发票版式', 'doing', 'high', 'm-mei', 6], ['p-billing', 'Backfill March invoices', '回填三月账单', 'review', 'urgent', 'a-bobbin', 1],
    ['p-billing', 'Add proration for plan changes', '为套餐变更加入按比例计费', 'doing', 'high', 'm-alex', 8], ['p-billing', 'Reconcile Stripe payouts', '对账 Stripe 结算', 'done', 'medium', 'a-bobbin', -4],
    ['p-billing', 'Write the dunning email sequence', '撰写催缴邮件序列', 'todo', 'medium', 'a-spindle', 11], ['p-billing', 'Collect tax IDs at checkout', '结账时收集税号', 'todo', 'low', 'm-alex', 16],
    ['p-billing', 'Audit refund edge cases', '审查退款边界情况', 'done', 'high', 'a-warp', -6], ['p-billing', 'Retire the legacy coupon import', '下线旧优惠券导入', 'cancelled', 'low', undefined, undefined],
    ['p-research', 'Synthesize the 12 onboarding interviews', '整理 12 场引导访谈', 'review', 'high', 'a-weft', 3], ['p-research', 'Build the competitor pricing matrix', '制作竞品定价矩阵', 'done', 'medium', 'a-weft', -3],
    ['p-research', 'Draft a survey for churned users', '起草流失用户问卷', 'doing', 'medium', 'm-lin', 5], ['p-research', 'Recruit 5 enterprise admins', '招募 5 位企业管理员', 'todo', 'medium', 'm-priya', 7],
    ['p-research', 'Tag support tickets by theme', '按主题标注客服工单', 'doing', 'medium', 'a-shuttle', 4], ['p-research', 'Refresh the user personas', '更新用户画像', 'todo', 'low', 'm-mei', 13],
    ['p-research', 'Present the findings readout', '分享研究结论', 'todo', 'medium', 'a-weft', 14], ['p-research', 'Interview consent template', '访谈知情同意模板', 'done', 'low', 'm-lin', -9],
    ['p-ops', 'Close the September books', '关闭九月账簿', 'doing', 'urgent', 'a-bobbin', 0], ['p-ops', 'Collect SOC 2 evidence', '收集 SOC 2 证据', 'doing', 'high', 'm-tomas', 5],
    ['p-ops', 'Renew vendor contracts', '续签供应商合同', 'todo', 'medium', 'm-tomas', 12], ['p-ops', 'Triage the overnight support queue', '处理夜间客服队列', 'doing', 'medium', 'a-shuttle', 0],
    ['p-ops', 'Update the expense policy', '更新报销政策', 'review', 'low', 'm-tomas', 6], ['p-ops', 'Offboarding checklist for Spindle', '纱锭下线交接清单', 'todo', 'high', 'm-lin', 2],
    ['p-ops', 'Q4 budget forecast', '第四季度预算预测', 'todo', 'high', 'a-bobbin', 10], ['p-ops', 'Contractor access review', '外包人员权限复核', 'done', 'medium', 'm-alex', -5],
    ['p-growth', 'Launch week content calendar', '发布周内容日历', 'doing', 'high', 'a-spindle', 4], ['p-growth', 'Landing page A/B test', '落地页 A/B 测试', 'todo', 'medium', 'm-priya', 9],
    ['p-growth', 'Partner newsletter swap', '合作伙伴简报互换', 'todo', 'low', 'm-priya', 15], ['p-growth', 'SEO audit of the docs', '文档 SEO 审计', 'review', 'medium', 'a-weft', 3],
    ['p-growth', 'Case study: Northwind', '客户案例：Northwind', 'doing', 'medium', 'm-priya', 8], ['p-growth', 'Referral program spec', '推荐计划方案', 'done', 'medium', 'm-mei', -7],
    ['p-growth', 'Social launch thread', '社媒发布串', 'todo', 'low', 'a-spindle', 11], ['p-growth', 'Podcast outreach list', '播客外联名单', 'cancelled', 'low', 'm-priya', undefined],
  ]
  const counters: Record<string, number> = {}
  const steps: T.Text[] = [L('Read the brief and related pages', '阅读简报与相关页面'), L('Gather inputs from the Space', '从 Space 收集输入'), L('Draft the result', '起草结果'), L('Self-check against acceptance notes', '对照验收说明自检')]
  c.tasks = rows.map((r, i): T.Task => {
    const [pid, en, zh, status, prio, who, due] = r
    const key = c.projects.find((p) => p.id === pid)!.key
    counters[pid] = (counters[pid] ?? 0) + 1
    const isAgent = who?.startsWith('a-')
    const run: T.Run | undefined = isAgent && (status === 'review' || status === 'done') ? { id: `run-${i}`, status: 'done', startedAt: now - (30 + i) * H, finishedAt: now - (29 + i) * H, step: 4, steps, cost: 0.4 + (i % 5) * 0.3, outputs: [{ name: 'result.md', kind: 'doc', size: '4 KB' }, { name: 'changes.diff', kind: 'diff', size: '12 KB' }] }
      : isAgent && status === 'doing' && i % 2 === 0 ? { id: `run-${i}`, status: 'running', startedAt: now - 0.1 * H, step: 1, steps, cost: 0.2, outputs: [] } : undefined
    const review: T.Review | undefined = status === 'review' ? { state: 'pending', evidence: [L('Output matches the acceptance notes.', '输出符合验收说明。'), L('No unrelated files changed.', '没有改动无关文件。')], files: 3 + (i % 4), additions: 40 + i * 3, deletions: 5 + i, } : undefined
    return {
      ...b(`t-${i + 1}`, 24 * (20 - (i % 15)) + 6), spaceId: SPACE, key: `${key}-${counters[pid]}`, title: L(en, zh),
      description: L(`Context for “${en}”. Owner reports back in this thread when it is ready for review.`, `“${zh}”的背景说明。准备好评审时，负责人会在此线程回报。`),
      projectId: pid, ...(who ? { assigneeId: who } : {}), creatorId: i % 3 === 0 ? 'm-lin' : 'm-alex', status, priority: prio, ...(due != null ? { due: day(now, due) } : {}),
      labels: [], plan: isAgent && status !== 'todo' ? [{ id: 'pl1', title: L('Collect the inputs', '收集输入'), status: 'done' }, { id: 'pl2', title: L('Produce the draft', '产出草稿'), status: status === 'doing' ? 'accepted' : 'done' }, { id: 'pl3', title: L('Self-check', '自检'), status: status === 'doing' ? 'proposed' : 'done' }] : [],
      ...(run ? { run } : {}), ...(review ? { review } : {}),
      comments: i % 4 === 1 ? [{ id: `cm-${i}`, authorId: 'm-lin', at: now - 20 * H, body: L('Please keep this on the critical path.', '请把它放在关键路径上。') }] : [],
    }
  })

  // ---------- pages ----------
  const pg = (id: string, icon: string, en: string, zh: string, blocks: [T.Block['type'], string, string][], ageH: number): T.Page => ({
    ...b(id, ageH), revision: 3, spaceId: SPACE, title: L(en, zh), icon, audience: 'space', comments: [],
    blocks: blocks.map((x, i) => ({ id: `${id}-b${i}`, type: x[0], text: L(x[1], x[2]) })),
  })
  c.pages = [
    pg('pg-launch', '🚀', 'Atlas 2.0 launch plan', 'Atlas 2.0 发布计划', [['h', 'Goals', '目标'], ['p', 'Ship to all customers with zero downtime.', '零停机向全部客户发布。'], ['todo', 'Release candidate signed off', '发布候选版签字确认'], ['todo', 'Rollback runbook reviewed', '回滚预案已评审']], 24 * 6),
    pg('pg-research', '🔎', 'Onboarding interview notes', '引导访谈笔记', [['p', 'Twelve interviews with enterprise admins.', '十二场企业管理员访谈。'], ['quote', 'I need SSO before I invite anyone.', '邀请任何人之前我得先配好 SSO。']], 24 * 4),
    pg('pg-brand', '✍️', 'Brand voice guide', '品牌语气指南', [['h', 'Voice', '语气'], ['p', 'Plain, warm, precise. Say “Atlas”, not “the platform”.', '平实、温暖、精确。说 “Atlas”，不要说 “该平台”。']], 24 * 20),
    pg('pg-policy', '📋', 'Expense policy', '报销政策', [['p', 'Expenses above $200 need manager approval.', '超过 200 美元的报销需要经理批准。']], 24 * 12),
    pg('pg-runbook', '🛟', 'Rollback runbook', '回滚预案', [['h', 'When to roll back', '何时回滚'], ['p', 'Error rate above 2% for 10 minutes.', '错误率 10 分钟内高于 2%。']], 24 * 3),
    pg('pg-ret', '🗓️', 'Retro: Beta week', '复盘：内测周', [['p', 'What went well, what did not.', '哪些顺利，哪些不顺。']], 24 * 15),
  ]
  const revs: Record<string, T.Revision[]> = {}
  // Revisions are chronological: the newest one is dated at the page's last edit, the creation two days before it.
  // `before` is the page as it was before that change; the page itself is the state after the newest one.
  const researchPage = c.pages.find((p) => p.id === 'pg-research')!
  researchPage.blocks = researchPage.blocks.map((blk, i) => (i === 1 ? { ...blk, type: 'callout' as const } : blk))
  const brandPage = c.pages.find((p) => p.id === 'pg-brand')!
  brandPage.blocks = [...brandPage.blocks, { id: 'pg-brand-b2', type: 'table', text: L('Voice dos and don’ts', '语气的该与不该'), rows: [['Say', 'Avoid'], ['Atlas', 'the platform']] }]
  const introOld = L('First draft of the opening line.', '开头第一稿。')
  const pageRevs = (p: T.Page, summary: T.Text, editedBefore: T.Block[], actor: string): T.Revision[] => {
    const lastEdit = p.updatedAt
    return [
      { id: `rev-${p.id}-2`, entityId: p.id, entityType: 'page', rev: 2, at: lastEdit, actorId: actor, summary, changes: [], before: { ...p, revision: 2, blocks: editedBefore } },
      { id: `rev-${p.id}-1`, entityId: p.id, entityType: 'page', rev: 1, at: lastEdit - 48 * H, actorId: 'm-lin', summary: L('Created the page', '创建页面'), changes: [], before: { ...p, revision: 1, blocks: [] } },
    ]
  }
  const launch = c.pages.find((p) => p.id === 'pg-launch')!
  revs[launch.id] = pageRevs(launch, L('Edited the intro', '编辑了开头'), launch.blocks.map((blk, i) => (i === 1 ? { ...blk, text: introOld } : blk)), 'm-mei')
  revs[researchPage.id] = pageRevs(researchPage, L('Turned the quote into a callout', '把引用改成提示框'), researchPage.blocks.map((blk, i) => (i === 1 ? { ...blk, type: 'quote' as const } : blk)), 'm-lin')
  revs[brandPage.id] = pageRevs(brandPage, L('Turned the list into a table', '把列表改成表格'), brandPage.blocks.map((blk) => (blk.id === 'pg-brand-b2' ? { id: blk.id, type: 'ul' as const, text: L('Say “Atlas”; avoid “the platform”', '说“Atlas”，避免说“该平台”') } : blk)), 'm-mei')

  // ---------- sessions & workspaces ----------
  c.workspaces = [{ ...b('ws-atlas', 24 * 90), name: 'atlas', path: '~/code/atlas' }, { ...b('ws-docs', 24 * 60), name: 'research-docs', path: '~/docs/research' }]
  const msg = (id: string, role: 'user' | 'assistant', en: string, zh: string, ageH: number, extra: Partial<T.ChatMessage> = {}): T.ChatMessage => ({ id, role, text: L(en, zh), at: now - ageH * H, ...extra })
  const ses = (id: string, en: string, zh: string, ws: string | undefined, status: T.Session['status'], pinned: boolean, ageH: number, messages: T.ChatMessage[]): T.Session => ({ ...b(id, ageH), updatedAt: now - ageH * H, title: L(en, zh), ...(ws ? { workspaceId: ws } : {}), model: 'DeepSeek-V4.1-Flash', preset: L('General', '通用'), pinned, status, messages })
  c.sessions = [
    ses('s-1', 'Why is the export test flaky?', '导出测试为什么不稳定？', 'ws-atlas', 'idle', true, 5, [
      msg('s1m1', 'user', 'The export test fails about one run in ten. Can you find out why?', '导出测试大约每十次失败一次，能查查原因吗？', 5.5),
      msg('s1m2', 'assistant', 'It depends on file ordering: the fixture writes two files in the same millisecond. I pinned the sort and the test is stable over 200 runs.', '它依赖文件顺序：测试夹具在同一毫秒内写入了两个文件。我固定了排序，连续 200 次运行都稳定。', 5.2, { tools: [
        { id: 'tc1', name: 'read_file', arg: 'tests/export.test.ts', status: 'ok', ms: 120, result: '84 lines' },
        { id: 'tc2', name: 'shell', server: 'sandbox', arg: 'pnpm test export --repeat 200', status: 'ok', ms: 48200, result: '200 passed' },
        { id: 'tc3', name: 'edit_file', arg: 'tests/export.test.ts', status: 'ok', ms: 90, diff: { add: 6, del: 3 } },
      ] }),
    ]),
    ses('s-2', 'Draft the Atlas 2.0 release notes', '起草 Atlas 2.0 发布说明', 'ws-atlas', 'needs-you', false, 1, [
      msg('s2m1', 'user', 'Draft release notes from the merged PRs since 1.9.', '根据 1.9 之后合并的 PR 起草发布说明。', 1.5),
      msg('s2m2', 'assistant', 'I need to publish the draft to the docs site so you can preview it.', '我需要把草稿发布到文档站点，方便你预览。', 1.2, { approval: { id: 'ap1', title: L('Publish draft to docs preview', '把草稿发布到文档预览'), reason: L('You asked for a preview link.', '你要求提供预览链接。'), risk: 'low', status: 'pending', effects: [L('Creates docs/preview/atlas-2.0.md', '创建 docs/preview/atlas-2.0.md'), L('Opens a preview URL valid for 24h', '生成 24 小时有效的预览链接')] } }),
    ]),
    ses('s-3', 'Which interviews mention SSO?', '哪些访谈提到了 SSO？', 'ws-docs', 'idle', false, 26, [
      msg('s3m1', 'user', 'Which of the twelve interviews mention SSO?', '十二场访谈里哪些提到了 SSO？', 26),
      msg('s3m2', 'assistant', 'Seven of twelve. Most say they need it before inviting colleagues.', '十二场中有七场。多数人说邀请同事前必须先配置。', 25.9, { question: { id: 'q1', title: L('Save this as a research page?', '要保存为研究页面吗？'), options: [L('Yes, in Research', '是，保存到研究'), L('No, keep in chat', '否，仅保留在对话中')] } }),
    ]),
    ses('s-4', 'Plan the billing migration', '规划计费迁移', 'ws-atlas', 'running', false, 0.3, [
      msg('s4m1', 'user', 'Plan a safe migration to usage-based billing.', '规划一个安全的按量计费迁移方案。', 0.4),
      msg('s4m2', 'assistant', 'Reading the current invoice schema before proposing steps…', '先读取当前发票结构，再提出步骤……', 0.3, { tools: [{ id: 'tc4', name: 'read_file', arg: 'billing/schema.sql', status: 'running', ms: 0 }] }),
    ]),
    ses('s-5', 'Summarize competitor pricing', '总结竞品定价', undefined, 'idle', false, 70, [msg('s5m1', 'user', 'Summarize competitor pricing in a table.', '用表格总结竞品定价。', 70), msg('s5m2', 'assistant', 'Three competitors use seat pricing; two moved to usage-based this year.', '三家竞品按席位定价；两家今年转向按量计费。', 69.9)]),
    ses('s-6', 'Spindle handoff notes', '纱锭交接说明', undefined, 'idle', false, 48, [msg('s6m1', 'user', 'List what Spindle owns so Priya can take over.', '列出纱锭负责的内容，方便普丽娅接手。', 48), msg('s6m2', 'assistant', 'Two duties and four open tasks. I drafted a handoff page.', '两项职责和四个未完成任务。我起草了交接页面。', 47.9)]),
  ]

  // ---------- channels ----------
  const chan = (id: string, en: string, zh: string, tEn: string, tZh: string, members: string[], unread: number): T.Channel => ({ ...b(id, 24 * 100), spaceId: SPACE, name: L(en, zh), topic: L(tEn, tZh), memberIds: members, unread })
  c.channels = [
    chan('ch-general', 'general', '综合', 'Everything that is not elsewhere.', '其他频道之外的一切。', ['m-lin', 'm-mei', 'm-alex', 'm-priya', 'm-tomas', 'a-weft'], 0),
    chan('ch-launch', 'launch', '发布', 'Atlas 2.0 launch coordination.', 'Atlas 2.0 发布协调。', ['m-lin', 'm-alex', 'm-priya', 'a-warp', 'a-spindle'], 3),
    chan('ch-agents', 'agents', '智能体', 'Where agents report and ask.', '智能体汇报与提问的地方。', ['m-lin', 'a-weft', 'a-warp', 'a-bobbin', 'a-shuttle'], 1),
    chan('ch-ops', 'ops', '运营', 'Finance, compliance and support.', '财务、合规与客服。', ['m-lin', 'm-tomas', 'a-bobbin', 'a-shuttle'], 0),
  ]
  const cm = (id: string, ch: string, by: string, en: string, zh: string, ageH: number, extra: Partial<T.ChannelMessage> = {}): T.ChannelMessage => ({ ...b(id, ageH), channelId: ch, authorId: by, body: L(en, zh), at: now - ageH * H, ...extra })
  c.messages = [
    cm('cm1', 'ch-general', 'm-lin', 'Welcome Ye Qing, who joins us as a contractor this week.', '欢迎本周作为外聘顾问加入的叶青。', 30),
    cm('cm2', 'ch-general', 'm-mei', 'New invoice mockups are in the design page.', '新的发票原型已放在设计页面。', 8),
    cm('cm3', 'ch-launch', 'm-alex', 'RC build is blocked on one flaky test.', 'RC 构建被一个不稳定的测试卡住了。', 6),
    cm('cm4', 'ch-launch', 'a-warp', 'Fixed the flaky export test; RC build restarting.', '已修复不稳定的导出测试；RC 构建重新开始。', 4.5),
    cm('cm5', 'ch-launch', 'm-priya', 'Can someone confirm the launch date for the newsletter?', '谁能确认一下简报要用的发布日期？', 2, { taskId: 't-5' }),
    cm('cm6', 'ch-agents', 'a-shuttle', 'Escalating a $480 refund request to a human.', '将一笔 480 美元的退款请求升级给人工。', 3, { card: { kind: 'escalate', toId: 'm-tomas', reason: L('Above the $200 limit', '超过 200 美元上限') } }),
    cm('cm7', 'ch-ops', 'a-bobbin', 'September close: 3 items need a human to post.', '九月关账：有 3 项需要人工过账。', 10),
  ]

  // ---------- inbox ----------
  const ib = (id: string, kind: T.InboxKind, en: string, zh: string, sEn: string, sZh: string, from: string, ageH: number, needsYou: boolean, extra: Partial<T.InboxItem> = {}): T.InboxItem => ({ ...b(id, ageH), spaceId: SPACE, kind, title: L(en, zh), summary: L(sEn, sZh), fromId: from, state: 'open', needsYou, replies: [], ...extra })
  c.inbox = [
    ib('i-1', 'approval', 'Warp wants to push release/2.0-rc1', 'Warp 想推送 release/2.0-rc1', 'Pushes 14 commits to the release branch. Tests are green.', '向发布分支推送 14 个提交。测试均已通过。', 'a-warp', 0.4, true, { ref: { type: 'task', id: 't-2' } }),
    ib('i-2', 'requisition', 'Hire: QA engineer (agent)', '招聘：测试工程师（智能体）', 'Alex requests a standing QA agent, budget $180 / month.', 'Alex 申请一名长期测试智能体，预算每月 180 美元。', 'm-alex', 3, true, { ref: { type: 'requisition', id: 'rq-1' } }),
    ib('i-3', 'proposal', 'Offboard Spindle: confirm last step', '下线纱锭：确认最后一步', 'Revoke tool access and archive memory. Handoff to Priya is done.', '撤销工具权限并归档记忆。向普丽娅的交接已完成。', 'a-spindle', 5, true, { ref: { type: 'offboarding', id: 'ob-1' } }),
    ib('i-4', 'approval', 'Shuttle: refund of $480 needs a human', 'Shuttle：480 美元退款需要人工', 'Customer Northwind asked for a refund after a duplicate charge.', '客户 Northwind 因重复扣款申请退款。', 'a-shuttle', 3, true),
    ib('i-5', 'draft', 'Draft ready: Atlas 2.0 release notes', '草稿就绪：Atlas 2.0 发布说明', 'Spindle finished the draft. Review before it goes to the docs site.', '纱锭完成了草稿。发布到文档站点前请审阅。', 'a-spindle', 6, true, { ref: { type: 'task', id: 't-1' } }),
    ib('i-6', 'mention', 'Priya mentioned you in #launch', '普丽娅在 #launch 提到了你', '“Can someone confirm the launch date for the newsletter?”', '“谁能确认一下简报要用的发布日期？”', 'm-priya', 2, false),
    ib('i-7', 'assignment', 'You were assigned: Offboarding checklist for Spindle', '你被分配：纱锭下线交接清单', 'Due in 2 days, high priority.', '2 天后到期，高优先级。', 'm-alex', 9, false, { ref: { type: 'task', id: 't-30' } }),
    ib('i-8', 'brief', 'Morning brief', '晨间简报', '6 tasks due this week, 2 need review, 1 agent on probation.', '本周 6 项任务到期，2 项待评审，1 个智能体在试用期。', 'a-weft', 2, false),
    ib('i-9', 'alert', 'Cash runway below 14 months', '资金可支撑时间不足 14 个月', 'Bobbin: Q4 forecast shows burn up 9%.', 'Bobbin：第四季度预测显示支出增加 9%。', 'a-bobbin', 20, true),
    ib('i-10', 'reminder', 'SOC 2 evidence due Friday', 'SOC 2 证据周五到期', 'Eleven of fourteen items collected.', '十四项中已收集十一项。', 'm-tomas', 22, false),
    ib('i-11', 'approval', 'Weft: share interview excerpts with Priya', 'Weft：向普丽娅分享访谈摘录', 'Excerpts are anonymised; consent forms attached.', '摘录已匿名化，并附知情同意书。', 'a-weft', 28, false, { state: 'later', laterUntil: now + 4 * H }),
    ib('i-12', 'mention', 'Mei commented on the invoice layout', '苏梅评论了发票版式', '“Totals should align right.”', '“合计应右对齐。”', 'm-mei', 30, false, { state: 'done' }),
    ib('i-13', 'draft', 'Charter update for Weft', 'Weft 的章程更新', 'Adds “never contact customers directly”.', '新增 “绝不直接联系客户”。', 'a-weft', 50, true, { ref: { type: 'resident', id: 'a-weft' } }),
    ib('i-14', 'reminder', 'Shuttle probation decision due in 18 days', 'Shuttle 试用期决定还有 18 天', 'Review the scorecard when ready.', '准备好后请查看评分卡。', 'a-shuttle', 12, false),
    ib('i-15', 'brief', 'Weekly digest', '每周摘要', '9 tasks done, 2 automations failed once, 3 new signals.', '完成 9 项任务，2 个自动化各失败一次，新增 3 条信号。', 'a-weft', 70, false, { state: 'done' }),
  ]

  // ---------- goals ----------
  const kr = (id: string, en: string, zh: string, kind: 'manual' | 'metric', start: number, target: number, cur: number, unit: string): T.KeyResult => ({ id, title: L(en, zh), kind, start, target, current: cur, unit, checkIns: cur > start ? [{ at: now - 6 * D, value: (start + cur) / 2, note: L('Mid-point check-in', '中期更新') }, { at: now - D, value: cur }] : [] })
  const obj = (id: string, en: string, zh: string, owner: string, participants: string[], health: T.Health, krs: T.KeyResult[]): T.Objective => ({ ...b(id, 24 * 40), spaceId: SPACE, title: L(en, zh), ownerId: owner, participantIds: participants, start: day(now, -40), end: day(now, 50), krs, confidence: health })
  c.objectives = [
    obj('o-1', 'Launch Atlas 2.0 without incidents', '无事故发布 Atlas 2.0', 'm-alex', ['m-lin', 'm-mei', 'a-warp', 'a-spindle'], 'at-risk', [kr('k1', 'Release candidate passes all checks', '发布候选版通过全部检查', 'manual', 0, 100, 60, '%'), kr('k2', 'Customers upgraded in week one', '首周完成升级的客户', 'metric', 0, 400, 130, ''), kr('k3', 'P1 incidents in launch week', '发布周 P1 事故数', 'metric', 3, 0, 1, '')]),
    obj('o-2', 'Double qualified signups', '把合格注册翻倍', 'm-priya', ['m-mei', 'a-spindle', 'a-weft'], 'on-track', [kr('k4', 'Qualified signups per week', '每周合格注册数', 'metric', 120, 240, 175, ''), kr('k5', 'Partner newsletters published', '发布的合作简报数', 'manual', 0, 4, 1, '')]),
    obj('o-3', 'Pass SOC 2 Type I', '通过 SOC 2 Type I', 'm-tomas', ['m-lin', 'a-bobbin', 'a-shuttle'], 'off-track', [kr('k6', 'Controls with evidence', '已有证据的控制项', 'manual', 0, 14, 11, ''), kr('k7', 'Open audit findings', '未关闭的审计发现', 'metric', 9, 0, 6, '')]),
  ]

  // ---------- automations ----------
  const au = (id: string, kind: 'schedule' | 'rule', en: string, zh: string, wEn: string, wZh: string, doEn: string, doZh: string, who: string, approve: boolean, enabled: boolean, next: number | undefined, last: T.Automation['lastStatus']): T.Automation => ({ ...b(id, 24 * 30), spaceId: SPACE, kind, name: L(en, zh), when: L(wEn, wZh), what: L(doEn, doZh), whoId: who, needsApproval: approve, enabled, ...(next != null ? { nextRunAt: now + next * H } : {}), ...(last ? { lastStatus: last } : {}) })
  c.automations = [
    au('au-1', 'schedule', 'Monday interview synthesis', '周一访谈综合', 'Every Monday 09:00', '每周一 09:00', 'Summarize new interviews into the research page', '把新访谈整理进研究页面', 'a-weft', false, true, 60, 'ok'),
    au('au-2', 'schedule', 'Nightly build and smoke test', '每晚构建与冒烟测试', 'Every day 02:00', '每天 02:00', 'Build main and run the smoke suite', '构建主干并运行冒烟套件', 'a-warp', false, true, 9, 'ok'),
    au('au-3', 'schedule', 'Stripe payout reconciliation', 'Stripe 结算对账', 'Every day 06:30', '每天 06:30', 'Reconcile payouts against invoices', '把结算与发票对账', 'a-bobbin', false, true, 13, 'failed'),
    au('au-4', 'schedule', 'Morning brief', '晨间简报', 'Weekdays 08:30', '工作日 08:30', 'Send me today’s brief in the Inbox', '把今天的简报发到我的收件箱', 'a-weft', false, true, 15, 'ok'),
    au('au-5', 'schedule', 'Month-end close draft', '月末关账草稿', 'Day 1 of each month, 10:00', '每月 1 日 10:00', 'Prepare close entries for a human to post', '准备关账分录，供人工过账', 'a-bobbin', true, true, 24 * 12, 'needs-approval'),
    au('au-6', 'schedule', 'Weekly blog draft', '每周博客草稿', 'Thursdays 10:00', '每周四 10:00', 'Draft a blog post from this week’s changes', '根据本周变更起草博客', 'a-spindle', true, false, undefined, 'ok'),
    au('au-7', 'rule', 'Escalate large refunds', '升级大额退款', 'When a refund request is above $200', '当退款申请超过 200 美元时', 'Send to Tomás for approval and notify #ops', '提交给雷托马审批并通知 #ops', 'a-shuttle', true, true, undefined, 'ok'),
    au('au-8', 'rule', 'Flag at-risk objectives', '标记有风险的目标', 'When key result confidence drops to at-risk', '当关键结果信心降为有风险时', 'Post to #general and add to the next brief', '发到 #general 并加入下一份简报', 'a-weft', false, true, undefined, 'ok'),
  ]
  const runs: T.AutomationRun[] = []
  c.automations.forEach((a, ai) => {
    for (let k = 0; k < 14; k++) {
      const bad = (a.lastStatus === 'failed' && k === 0) || (ai === 2 && (k === 2 || k === 9)) || (ai % 3 === 1 && k === 6 + ai)
      runs.push({ ...b(`ar-${ai}-${k}`, 20 + k * 24), automationId: a.id, at: now - (20 + k * 24) * H, status: bad ? 'failed' : a.lastStatus === 'needs-approval' && k === 0 ? 'needs-approval' : 'ok', ms: 1800 + ai * 900 + k * 200, summary: bad ? L('Stripe API returned 429; retried twice.', 'Stripe API 返回 429；已重试两次。') : L('Completed without changes needing review.', '已完成，无需评审的改动。') })
    }
  })
  c.automationRuns = runs

  // ---------- signals & dashboards ----------
  const sg = (id: string, en: string, zh: string, sEn: string, sZh: string, src: string, rel: number, ageH: number, sev: T.Story['severity']): T.Story => ({ ...b(id, ageH), spaceId: SPACE, title: L(en, zh), summary: L(sEn, sZh), source: src, relevance: rel, at: now - ageH * H, severity: sev, saved: false })
  c.stories = [
    sg('sg-1', 'Competitor moves to usage-based pricing', '竞品转向按量计费', 'Northloom announced per-run pricing starting next month.', 'Northloom 宣布下月起按运行次数计费。', 'northloom.io/blog', 92, 3, 'urgent'),
    sg('sg-2', 'Enterprise buyers ask for SOC 2 reports', '企业买家要求 SOC 2 报告', 'Three of five recent inbound leads asked about SOC 2.', '最近五条入站线索中有三条询问 SOC 2。', 'CRM', 88, 9, 'watch'),
    sg('sg-3', 'Atlas mentioned on a popular newsletter', 'Atlas 被热门简报提及', 'The Weekly Build featured the beta; traffic is up 30%.', 'The Weekly Build 推荐了内测版；流量上升 30%。', 'weeklybuild.dev', 76, 14, 'info'),
    sg('sg-4', 'Refund requests up 18% week on week', '退款申请环比增加 18%', 'Mostly duplicate charges after plan changes.', '多为套餐变更后的重复扣款。', 'Support', 81, 20, 'watch'),
    sg('sg-5', 'New data-residency regulation drafted', '新数据驻留法规草案发布', 'Could affect EU customers in Q2.', '可能在第二季度影响欧盟客户。', 'eurlex.eu', 64, 30, 'watch'),
    sg('sg-6', 'Open-source agent harness trending', '开源智能体框架走红', 'A new harness gained 4k stars this week.', '一个新框架本周获得 4 千星标。', 'GitHub', 58, 36, 'info'),
    sg('sg-7', 'Docs search queries show onboarding gaps', '文档搜索词暴露引导缺口', 'Top query: “invite members with SSO”.', '热门搜索：“使用 SSO 邀请成员”。', 'Docs analytics', 85, 40, 'watch'),
    sg('sg-8', 'Partner Northwind renewing early', '合作方 Northwind 提前续约', 'Their admin shared a positive review in the community.', '对方管理员在社区分享了好评。', 'Community', 70, 52, 'info'),
    sg('sg-9', 'Cloud outage affected two vendors', '云故障影响了两家供应商', 'No impact on Atlas so far.', '目前对 Atlas 没有影响。', 'status feeds', 49, 60, 'info'),
    sg('sg-10', 'Churn survey draft finished', '流失问卷草稿完成', 'Weft recommends adding a price-sensitivity question.', 'Weft 建议加入价格敏感度问题。', 'Weft', 66, 70, 'info'),
  ]
  /** Smooth deterministic series: base with a gentle trend and two sine components, so charts read as curves rather than steps. */
  const wave = (base: number, n: number, trend: number, phase: number, amp = 0.09): number[] => Array.from({ length: n }, (_, i) => {
    const v = base * (1 + (trend * i) / Math.max(1, n - 1) + amp * Math.sin(i * 0.55 + phase) + amp * 0.4 * Math.sin(i * 1.3 + phase * 2))
    return base < 40 ? Math.round(v * 10) / 10 : Math.round(v)
  })
  const spark = (a: number, n: number): number[] => wave(a, n, 0.25, 0.6, 0.1)
  const sr = (id: string, en: string, zh: string, data: number[]): T.DashSeries => ({ id, label: L(en, zh), data })
  const dayArr = (n: number, f: (i: number) => number): number[] => Array.from({ length: n }, (_, i) => f(i))
  const heat = (n: number, seedv: number): number[] => dayArr(n, (i) => { const wd = (i + seedv) % 7; return wd === 5 || wd === 6 ? Math.round(1 + ((i * 3 + seedv) % 3)) : Math.round(4 + ((i * 7 + seedv * 3) % 9) + Math.sin(i / 3) * 2) })
  const trk = (n: number, bad: number[], warn: number[]): number[] => dayArr(n, (i) => (bad.includes(i) ? 2 : warn.includes(i) ? 1 : 0))
  c.dashboards = [
    { ...b('db-1', 24 * 30), spaceId: SPACE, name: L('Launch health', '发布健康度'), summary: L('Release candidate is one flaky test from green; upgrades start next week.', '发布候选版只差一个不稳定测试就能转绿；升级将于下周开始。'), shared: true, cards: [
      { id: 'dc1', kind: 'stat', title: L('Tasks done', '已完成任务'), value: '9', unit: '/ 40', delta: '+3', data: spark(5, 14) },
      { id: 'dc2', kind: 'stat', title: L('Open P1 bugs', '未关闭 P1 缺陷'), value: '1', delta: '-2', data: wave(3, 14, -0.6, 1.2, 0.12) },
      { id: 'dc9', kind: 'stat', title: L('Build success', '构建成功率'), value: '96.4', unit: '%', delta: '+2.1%', data: wave(92, 14, 0.05, 0.3, 0.015) },
      { id: 'dc10', kind: 'stat', title: L('Review time', '评审耗时'), value: '3.2', unit: 'h', delta: '-18%', data: wave(4.2, 14, -0.25, 2, 0.08) },
      { id: 'dc3', kind: 'chart', chart: 'area', title: L('Builds per day', '每日构建数'), value: '14', data: wave(14, 21, 0.3, 0.4, 0.14), series: [sr('prior', 'Previous 3 weeks', '前三周', wave(12, 21, 0.1, 1.4, 0.12))] },
      { id: 'dc11', kind: 'chart', chart: 'radial', title: L('Release readiness', '发布就绪度'), value: '82', unit: '%', data: [82], caption: L('Checklist items passed', '已通过的检查项') },
      { id: 'dc12', kind: 'chart', chart: 'stacked', title: L('Tests by suite', '各套件测试数'), value: '1,284', data: [], labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], labelsZh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'], series: [sr('pass', 'Passed', '通过', [212, 230, 244, 251, 262, 120, 98]), sr('retry', 'Retried', '重试', [14, 12, 18, 9, 11, 4, 3]), sr('fail', 'Failed', '失败', [6, 4, 7, 3, 2, 1, 1])] },
      { id: 'dc13', kind: 'chart', chart: 'funnel', title: L('Rollout pipeline', '发布流水线'), value: '100%', data: [4200, 3600, 2100, 880], labels: ['Staged', 'Canary 5%', 'Half', 'Everyone'], labelsZh: ['预发布', '灰度 5%', '半量', '全量'] },
      { id: 'dc14', kind: 'chart', chart: 'barlist', title: L('Flaky tests by area', '不稳定测试分布'), value: '23', data: [9, 6, 4, 3, 1], labels: ['Export', 'Billing', 'Auth', 'Editor', 'Search'], labelsZh: ['导出', '计费', '认证', '编辑器', '搜索'] },
      { id: 'dc15', kind: 'chart', chart: 'heatmap', title: L('Deploy activity', '部署活跃度'), value: '212', data: heat(140, 2) },
      { id: 'dc16', kind: 'chart', chart: 'tracker', title: L('CI health, last 30 days', '近 30 天 CI 健康度'), value: '98.1%', data: trk(30, [6, 19], [3, 11, 12, 24]) },
    ] },
    { ...b('db-2', 24 * 25), spaceId: SPACE, name: L('Growth', '增长'), summary: L('Qualified signups up 46% since the first newsletter.', '自首期简报以来，合格注册增长 46%。'), shared: false, cards: [
      { id: 'dc4', kind: 'stat', title: L('Qualified signups', '合格注册'), value: '175', unit: '/ wk', delta: '+46%', data: wave(120, 14, 0.46, 0.2, 0.06) },
      { id: 'dc17', kind: 'stat', title: L('Signup to activation', '注册到激活'), value: '38.2', unit: '%', delta: '+4.0%', data: wave(33, 14, 0.15, 1, 0.03) },
      { id: 'dc18', kind: 'stat', title: L('Paid conversion', '付费转化'), value: '6.4', unit: '%', delta: '-0.3%', data: wave(6.6, 14, -0.05, 0.4, 0.04) },
      { id: 'dc19', kind: 'stat', title: L('Pipeline value', '销售管线价值'), value: '$184k', delta: '+12%', data: wave(150, 14, 0.2, 2.2, 0.05) },
      { id: 'dc5', kind: 'chart', chart: 'line', title: L('Traffic', '流量'), value: '12.4k', data: wave(520, 28, 0.55, 0.8, 0.1), series: [sr('prior', 'Previous 4 weeks', '前四周', wave(450, 28, 0.2, 1.6, 0.1))] },
      { id: 'dc20', kind: 'chart', chart: 'donut', title: L('Signups by channel', '各渠道注册'), value: '175', data: [62, 41, 33, 24, 15], labels: ['Content', 'Partners', 'Direct', 'Referral', 'Paid'], labelsZh: ['内容', '合作伙伴', '直接访问', '推荐', '付费'] },
      { id: 'dc21', kind: 'chart', chart: 'funnel', title: L('Signup funnel', '注册漏斗'), value: '6.4%', data: [12400, 3900, 1480, 790], labels: ['Visits', 'Signups', 'Activated', 'Paid'], labelsZh: ['访问', '注册', '激活', '付费'] },
      { id: 'dc22', kind: 'chart', chart: 'radar', title: L('Channel scorecard', '渠道评分卡'), value: '4.1', data: [4.6, 3.8, 4.2, 3.1, 4.4], labels: ['Reach', 'Quality', 'Speed', 'Cost', 'Retention'], labelsZh: ['触达', '质量', '速度', '成本', '留存'], series: [sr('prior', 'Last quarter', '上季度', [3.9, 3.5, 3.6, 3.3, 3.8])] },
      { id: 'dc23', kind: 'chart', chart: 'barlist', title: L('Top landing pages', '热门落地页'), value: '8', data: [4120, 3380, 2210, 1540, 980], labels: ['/pricing', '/atlas-2', '/docs/start', '/blog/launch', '/customers'], labelsZh: ['/pricing', '/atlas-2', '/docs/start', '/blog/launch', '/customers'] },
      { id: 'dc24', kind: 'chart', chart: 'bar', title: L('Signups per weekday', '每周各日注册'), value: '175', data: [31, 38, 35, 29, 24, 9, 9], labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], labelsZh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] },
    ] },
    { ...b('db-3', 24 * 20), spaceId: SPACE, name: L('Agent spend', '智能体开销'), summary: L('Agents spent $562 this month, 71% of budget.', '本月智能体花费 562 美元，占预算 71%。'), shared: false, cards: [
      { id: 'dc6', kind: 'stat', title: L('Month to date', '本月累计'), value: '$562', delta: '+9%', data: wave(300, 14, 0.5, 0.5, 0.05) },
      { id: 'dc7', kind: 'stat', title: L('Accepted outputs', '被采纳的产出'), value: '91', unit: '%', delta: '+3%', data: wave(86, 14, 0.06, 1.4, 0.015) },
      { id: 'dc25', kind: 'stat', title: L('Cost per task', '单任务成本'), value: '$1.84', delta: '-11%', data: wave(2.2, 14, -0.18, 0.9, 0.06) },
      { id: 'dc26', kind: 'stat', title: L('Runs this month', '本月运行次数'), value: '306', delta: '+24', data: wave(250, 14, 0.3, 2.4, 0.05) },
      { id: 'dc27', kind: 'chart', chart: 'area', title: L('Daily spend by agent', '各智能体每日花费'), value: '$562', data: [], series: [sr('warp', 'Warp', 'Warp', wave(8, 21, 0.2, 0.3)), sr('spindle', 'Spindle', '纱锭', wave(6, 21, 0.3, 1.1)), sr('weft', 'Weft', '纬线', wave(4, 21, 0.1, 2.0)), sr('bobbin', 'Bobbin', '梭芯', wave(3, 21, 0.35, 2.9))] },
      { id: 'dc28', kind: 'chart', chart: 'gauge', title: L('Budget used', '预算使用率'), value: '71', unit: '%', data: [71], caption: L('$562 of $800 this month', '本月 800 美元中已用 562 美元') },
      { id: 'dc8', kind: 'list', chart: 'barlist', title: L('Top spenders', '花费最高'), value: 'Warp', unit: '$', data: [201, 143, 118, 77, 19], labels: ['Warp', 'Spindle', 'Weft', 'Bobbin', 'Shuttle'], labelsZh: ['Warp', '纱锭', '纬线', '梭芯', '飞梭'] },
      { id: 'dc29', kind: 'chart', chart: 'donut', title: L('Spend by model', '各模型花费'), value: '$562', unit: '$', data: [296, 168, 98], labels: ['Large', 'Medium', 'Small'], labelsZh: ['大模型', '中模型', '小模型'] },
      { id: 'dc30', kind: 'chart', chart: 'bar', title: L('Cost per task type', '各任务类型成本'), value: '$1.84', unit: '$', data: [3.4, 2.6, 1.9, 1.2, 0.6], labels: ['Research', 'Build', 'Review', 'Write', 'Triage'], labelsZh: ['研究', '构建', '评审', '写作', '分诊'] },
      { id: 'dc31', kind: 'chart', chart: 'tracker', title: L('Agent run health', '智能体运行健康度'), value: '97.3%', data: trk(28, [9], [2, 14, 15, 22]) },
      { id: 'dc32', kind: 'chart', chart: 'line', title: L('Accepted output rate', '产出采纳率'), value: '91%', unit: '%', data: wave(86, 21, 0.07, 0.7, 0.02) },
    ] },
  ]
  c.plugins = seedPlugins(now)
  seedPersonal(c, now, SPACE)
  extendOrgSeed(c, now)

  const activity: T.Activity[] = [
    { id: 'ac-1', at: now - 4.5 * H, actorId: 'a-warp', verb: 'updated', entityType: 'task', entityId: 't-6', title: L('Fix the flaky export test', '修复不稳定的导出测试'), summary: L('Moved to done', '已移到完成') },
    { id: 'ac-2', at: now - 3 * H, actorId: 'a-shuttle', verb: 'escalated', entityType: 'inbox', entityId: 'i-4', title: L('Refund of $480', '480 美元退款'), summary: L('Escalated to a human', '已升级给人工') },
    { id: 'ac-3', at: now - 24 * H, actorId: 'm-lin', verb: 'created', entityType: 'task', entityId: 't-30', title: L('Offboarding checklist for Spindle', '纱锭下线交接清单') },
    { id: 'ac-p1', at: now - 2 * H, actorId: 'm-alex', verb: 'updated', entityType: 'page', entityId: 'pg-runbook', spaceId: SPACE, title: L('Rollback runbook', '回滚预案') },
    { id: 'ac-p2', at: now - 7 * H, actorId: 'a-weft', verb: 'created', entityType: 'page', entityId: 'pg-research', spaceId: SPACE, title: L('Onboarding interview notes', '引导访谈笔记') },
    { id: 'ac-p3', at: now - 26 * H, actorId: 'm-mei', verb: 'commented', entityType: 'page', entityId: 'pg-launch', spaceId: SPACE, title: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划') },
    { id: 'ac-p4', at: now - 50 * H, actorId: 'm-lin', verb: 'updated', entityType: 'database', entityId: 'db-roadmap', spaceId: SPACE, title: L('Atlas roadmap', 'Atlas 路线图') },
    { id: 'ac-p5', at: now - 3 * 24 * H, actorId: 'm-priya', verb: 'updated', entityType: 'page', entityId: 'pg-brand', spaceId: SPACE, title: L('Brand voice guide', '品牌语气指南') },
    { id: 'ac-p6', at: now - 4 * 24 * H, actorId: 'a-weft', verb: 'created', entityType: 'database', entityId: 'db-interviews', spaceId: SPACE, title: L('Customer interviews', '客户访谈') },
    { id: 'ac-p7', at: now - 6 * 24 * H, actorId: 'm-alex', verb: 'updated', entityType: 'page', entityId: 'pg-launch', spaceId: SPACE, title: L('Atlas 2.0 launch plan', 'Atlas 2.0 发布计划') },
    { id: 'ac-p8', at: now - 9 * 24 * H, actorId: 'm-mei', verb: 'updated', entityType: 'page', entityId: 'pg-policy', spaceId: SPACE, title: L('Expense policy', '报销政策') },
    { id: 'ac-p9', at: now - 11 * 24 * H, actorId: 'm-lin', verb: 'updated', entityType: 'page', entityId: 'pg-ret', spaceId: SPACE, title: L('Retro: Beta week', '复盘：内测周') },
  ]
  return { v: SEED_VERSION, account, currentSpaceId: SPACE, meId: 'm-lin', settings: DEFAULT_SETTINGS, c, revisions: revs, activity, seq: 1000 }
}
