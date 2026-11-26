/**
 * Conversation domain (flows D1-D4, F4, H4): rich transcripts (tool calls, approvals, questions, plan review,
 * deliverables), per-session runtime (queue, goal, todos, jobs, context meter) and a scripted streaming agent
 * that makes the surface feel alive. Mirrors the `session`, `workspace`, `interaction` and `goals` Remotes.
 * Transcripts persist to `cl-v3-conv`; titles, pin, archive and fork go through the shared `actions.session.*`.
 */
import { Emitter, shared } from '../../shared.ts'
import { store } from '../core.ts'
import { actions } from '../actions.ts'
import type { Id, Session, Text } from '../types.ts'

const L = (en: string, zh: string): Text => ({ en, zh })
const now = (): number => Date.now()
const H = 3600_000
let seq = 0
const uid = (p: string): string => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`

// ---------------- types ----------------
export type ToolKind = 'read' | 'search' | 'bash' | 'edit' | 'web' | 'todo' | 'subagent'
export type ToolStatus = 'queued' | 'running' | 'ok' | 'failed' | 'stopped'
export interface Hit { path: string; line: number; text: string }
export interface Tool {
  id: Id; kind: ToolKind; name: string; target: string; status: ToolStatus; ms: number
  add?: number; del?: number; command?: string; output?: string; exit?: number; path?: string
  oldText?: string; newText?: string; hits?: Hit[]; url?: string; title?: string; summary?: Text; error?: Text
}
export interface Att { id: Id; name: string; kind: 'image' | 'file' | 'ref-file' | 'ref-session'; size?: string }
export interface Usage { inTok: number; outTok: number; cache: number; secs: number; cost: number; tools: number }
export type Scope = string
export interface ScopeOption { value: string; label: Text }
export interface ApprovalReq {
  action: Text; target: string; reason: Text; effects: Text[]; risk: 'low' | 'risky'; command?: string
  state: 'pending' | 'approved' | 'denied' | 'expired' | 'auto'; scope?: Scope; decidedAt?: number
  /** Replaces the default once / hour / always choices (an empty list hides the scope row). */
  scopes?: ScopeOption[]
  /** Budget the approval commits, e.g. "$120 / month"; shown next to the scope. */
  budget?: Text
}
export interface QuestionOption { label: Text; desc?: Text }
export interface AskQuestion { title: Text; options: QuestionOption[]; free: boolean }
export interface Question { questions: AskQuestion[]; answers: (string | null)[]; state: 'pending' | 'answered' | 'skipped' }
export interface Plan { title: Text; steps: Text[]; state: 'pending' | 'approved' | 'rejected'; note?: string }
export interface ChangedFile { path: string; status: 'M' | 'A' | 'D'; add: number; del: number; oldText: string; newText: string; reviewed?: boolean }
export interface Presented { name: string; kind: 'md' | 'pdf' | 'image' | 'code'; size: string; summary: Text }
/** Charter / requisition draft reviewed in a Creator session (`SpecReviewPanel`). */
export interface HireDraft { roleName: Text; circleId: Id; circleName: Text; purpose: Text; kind: 'standing' | 'temporary'; duties: Text[]; autonomy: 'ask' | 'notify' | 'auto'; budget: number; probationDays: number; roleId?: Id; model?: string | undefined; systemPrompt?: Text | undefined; skills?: string[] | undefined; mcpServers?: string[] | undefined; plugins?: string[] | undefined }
export interface SpecRow { label: Text; value: Text }
export interface Spec {
  title: Text; eyebrow: Text; rows: SpecRow[]; state: 'pending' | 'approved' | 'rejected'; note?: string
  /** Current and proposed text of a charter edit; the proposed text is editable before approval. */
  before?: Text; after?: Text
  /** Which "Edit details" editor opens: the hire form, or the charter text. */
  edit?: 'hire' | 'charter'
  hire?: HireDraft
}
/** Automation drafted in conversation (`ScheduleCreateCard`). */
export interface ScheduleDraft { kind: 'schedule' | 'rule'; name: Text; when: Text; what: Text; whoId: Id; needsApproval: boolean; state: 'draft' | 'enabled' | 'discarded'; automationId?: Id }
/** A finished object the agent produced, linked from the transcript (agent on probation, charter version, archive receipt). */
export interface EntityCardData { type: 'resident' | 'charter' | 'offboarding' | 'automation'; id: Id; title: Text; body: Text; href: string; action: Text }
export type ItemBody =
  | { id: Id; kind: 'user'; text: Text; at: number; atts?: Att[] }
  | { id: Id; kind: 'assistant'; text: Text; at: number; streaming?: boolean; usage?: Usage }
  | { id: Id; kind: 'reasoning'; text: Text; secs: number; live?: boolean }
  | { id: Id; kind: 'tools'; tools: Tool[]; at: number }
  | { id: Id; kind: 'approval'; req: ApprovalReq; at: number }
  | { id: Id; kind: 'question'; q: Question; at: number }
  | { id: Id; kind: 'plan'; plan: Plan; at: number }
  | { id: Id; kind: 'spec'; spec: Spec; at: number }
  | { id: Id; kind: 'schedule'; draft: ScheduleDraft; at: number }
  | { id: Id; kind: 'entity'; card: EntityCardData; at: number }
  | { id: Id; kind: 'deliverables'; files: ChangedFile[]; presented: Presented[]; at: number }
  | { id: Id; kind: 'notice'; text: Text; tone: 'info' | 'warn' | 'danger'; at: number }
/** Every item may carry its author (a person id): channels show several speakers in one transcript. */
export type Item = ItemBody & { authorId?: Id }
export interface Todo { id: Id; text: Text; status: 'todo' | 'doing' | 'done' }
export interface Queued { id: Id; text: string }
export interface Job { id: Id; command: string; status: 'running' | 'done' | 'failed'; output: string; startedAt: number }
export interface SessionGoal { text: Text; status: 'active' | 'paused' | 'complete'; turns: number; budget: number }
export type Permission = 'read-only' | 'workspace-write' | 'auto-review' | 'full-access'
/** Scripted session kinds: Creator sessions (hire, offboard, charter, automation), an agent's own session, and a channel run. */
export interface FlowInfo { key: string; kind: 'hire' | 'offboard' | 'charter' | 'automation' | 'agent' | 'channel-run'; params: Record<string, string> }
export interface Lineage { parent?: { id: Id; title: Text }; children: { id: Id; name: Text; status: 'running' | 'done'; task: Text }[] }
export interface Extra {
  goal: SessionGoal | null; todos: Todo[]; queue: Queued[]; jobs: Job[]; ctx: number; ctxMax: number
  permission: Permission; planMode: boolean; model: string; effort: 'low' | 'medium' | 'high'
  lineage: Lineage; turns: number; steps: number; tokens: number
  flow?: FlowInfo
}
export interface Conv { items: Item[]; extra: Extra }
export const MODELS = ['DeepSeek-V4.1-Flash', 'Claude Sonnet 5.5', 'Claude Opus 5', 'GPT-5.2'] as const
const newExtra = (model: string): Extra => ({ goal: null, todos: [], queue: [], jobs: [], ctx: 3200, ctxMax: 200_000, permission: store.state.settings.defaultPermission, planMode: false, model, effort: 'medium', lineage: { children: [] }, turns: 0, steps: 0, tokens: 0 })

// ---------------- the conversation store ----------------
const KEY = 'cl-v3-conv'
class ConvCore extends Emitter {
  convs: Record<Id, Conv> = {}
  /** Session ids with a live scripted turn (not persisted). */
  live = new Set<Id>()
  private timer: ReturnType<typeof setTimeout> | undefined
  constructor() {
    super()
    try { const raw = localStorage.getItem(KEY); if (raw) this.convs = JSON.parse(raw) as Record<Id, Conv> } catch (e) { void e /* unreadable snapshot: transcripts are rebuilt from the sessions */ }
  }
  set(id: Id, c: Conv): void {
    this.convs = { ...this.convs, [id]: c }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(this.convs)) } catch (e) { void e /* quota: transcripts live in memory only */ } }, 300)
    this.emit()
  }
  setLive(id: Id, on: boolean): void { if (on) this.live.add(id); else this.live.delete(id); this.liveSnap = [...this.live].sort().join(','); this.emit() }
  liveSnap = ''
}
const g = shared.extra as { convCore?: ConvCore }
export const convCore: ConvCore = (g.convCore ??= new ConvCore())

// ---------------- adapters and seeds ----------------
function fromSession(x: Session): Conv {
  const items: Item[] = []
  for (const m of x.messages) {
    if (m.role === 'user') { items.push({ id: m.id, kind: 'user', text: m.text, at: m.at }); continue }
    if (m.tools?.length) items.push({ id: m.id + 't', kind: 'tools', at: m.at - 1000, tools: m.tools.map((tc): Tool => ({ id: tc.id, kind: tc.name === 'edit_file' ? 'edit' : tc.name === 'shell' ? 'bash' : 'read', name: tc.name, target: tc.arg, status: tc.status, ms: tc.ms, ...(tc.diff ? { add: tc.diff.add, del: tc.diff.del } : {}), ...(tc.name === 'shell' ? { command: tc.arg, output: tc.result ?? '', exit: 0 } : {}), ...(tc.result ? { summary: tc.result } : {}), path: tc.arg })) })
    items.push({ id: m.id, kind: 'assistant', at: m.at, text: m.text })
    if (m.approval) items.push({ id: m.approval.id, kind: 'approval', at: m.at + 1, req: { action: m.approval.title, target: 'docs.moonloom.dev', reason: m.approval.reason, effects: m.approval.effects, risk: m.approval.risk, state: m.approval.status, ...(m.approval.scope ? { scope: m.approval.scope } : {}) } })
    if (m.question) items.push({ id: m.question.id, kind: 'question', at: m.at + 1, q: { questions: [{ title: m.question.title, free: true, options: m.question.options.map((o) => ({ label: o })) }], answers: [m.question.answer != null ? String(m.question.answer) : null], state: m.question.answer != null ? 'answered' : 'pending' } })
  }
  const e = newExtra(x.model)
  e.ctx = 18_000 + items.length * 1200
  e.turns = x.messages.filter((m) => m.role === 'user').length
  return { items, extra: e }
}

const DIFF_OLD = `export function writeAll(files: File[]) {\n  for (const f of files) {\n    out.push({ name: f.name, at: Date.now() })\n  }\n  return out\n}\n`
const DIFF_NEW = `export function writeAll(files: File[]) {\n  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name))\n  for (const f of sorted) {\n    out.push({ name: f.name, seq: out.length })\n  }\n  return out\n}\n`
const TEST_OLD = `it('exports in order', async () => {\n  const res = await exportAll(fixture)\n  expect(res[0].name).toBe('a.csv')\n})\n`
const TEST_NEW = `it('exports in order', async () => {\n  const res = await exportAll(fixture)\n  expect(res.map((r) => r.name)).toEqual(['a.csv', 'b.csv'])\n})\n`
export const DEMO_FILES: ChangedFile[] = [
  { path: 'src/export/writer.ts', status: 'M', add: 5, del: 3, oldText: DIFF_OLD, newText: DIFF_NEW },
  { path: 'tests/export.test.ts', status: 'M', add: 2, del: 2, oldText: TEST_OLD, newText: TEST_NEW },
  { path: 'docs/export-ordering.md', status: 'A', add: 12, del: 0, oldText: '', newText: '# Export ordering\n\nFiles are sorted by name before writing.\n' },
]
export interface FsNode {
  path: string
  kind: 'dir' | 'file'
  lang?: string | undefined
  size?: string | undefined
}
export const FS_TREE: FsNode[] = [
  { path: 'src', kind: 'dir' },
  { path: 'src/export', kind: 'dir' },
  { path: 'src/export/writer.ts', kind: 'file', lang: 'ts', size: '1.4 KB' },
  { path: 'src/export/index.ts', kind: 'file', lang: 'ts', size: '128 B' },
  { path: 'tests', kind: 'dir' },
  { path: 'tests/export.test.ts', kind: 'file', lang: 'ts', size: '640 B' },
  { path: 'docs', kind: 'dir' },
  { path: 'docs/export-ordering.md', kind: 'file', lang: 'md', size: '2.1 KB' },
  { path: 'docs/product-spec.docx', kind: 'file', lang: 'office', size: '48 KB' },
  { path: 'docs/architecture.png', kind: 'file', lang: 'image', size: '186 KB' },
  { path: 'docs/handbook.pdf', kind: 'file', lang: 'pdf', size: '1.2 MB' },
  { path: 'data', kind: 'dir' },
  { path: 'data/q4-metrics.xlsx', kind: 'file', lang: 'excel', size: '34 KB' },
  { path: 'data/agent-budget.csv', kind: 'file', lang: 'csv', size: '4.2 KB' },
  { path: 'design', kind: 'dir' },
  { path: 'design/landing-preview.html', kind: 'file', lang: 'html', size: '3.6 KB' },
  { path: 'logs', kind: 'dir' },
  { path: 'logs/nightly-build.log', kind: 'file', lang: 'text', size: '8.9 KB' },
  { path: 'cordis.yml', kind: 'file', lang: 'yaml', size: '820 B' },
  { path: 'package.json', kind: 'file', lang: 'json', size: '412 B' },
  { path: 'README.md', kind: 'file', lang: 'md', size: '1.1 KB' },
]
export const FILE_BODY: Record<string, string> = {
  'src/export/writer.ts': DIFF_NEW + `\nexport async function flush() {\n  await Promise.all(out.map((o) => disk.write(o)))\n}\n`,
  'src/export/index.ts': `export { writeAll, flush } from './writer.ts'\n`,
  'tests/export.test.ts': TEST_NEW,
  'docs/export-ordering.md': '# Export ordering\n\nFiles are **sorted by name** before writing, so two files created in the same millisecond keep a stable order.\n\n- Sort key: `name` (locale compare)\n- Tie-break: sequence number\n\n| Case | Result |\n|---|---|\n| same millisecond | stable |\n| renamed file | re-sorted |\n',
  'docs/product-spec.docx': 'Atlas 2.0 Launch Specification\n\n1. Executive Summary\nAtlas 2.0 unifies deterministic export pipelines, multi-agent milestone planning, and real-time billing reconciliation across every Space.\n\n2. Key Deliverables\n- Deterministic export writer with stable locale ordering\n- Live Stripe payout ledger verification\n- Workspace file preview across Markdown, Code, Excel/CSV, Office, PDF, HTML, Image and Logs\n\n3. Sign-off & Rollout\nTarget release window: Q4 Week 48. Staging sign-off required from Engineering and Product leads.',
  'data/q4-metrics.xlsx': 'Metric,Oct,Nov,Dec Target,Delta\nQualified Signups,142,175,210,+23.2%\nActivation (24h),61%,68%,75%,+7.0%\nAgent Tasks Completed,88,124,150,+40.9%\nAvg Turn Cost ($),0.42,0.36,0.32,-14.3%\nP95 Export Latency (ms),480,310,250,-35.4%',
  'data/agent-budget.csv': 'Agent,Circle,Model,Spent ($),Budget ($),Status\nWarp,Engineering,DeepSeek-V4.1,164,200,Active\nWeft,Product,DeepSeek-V4.1,118,160,Active\nBobbin,Operations,DeepSeek-V4.1,92,140,Active\nShuttle,Support,DeepSeek-V4.1,74,120,Active\nHeddle,Product,DeepSeek-V4.1,45,110,Probation',
  'design/landing-preview.html': '<div style="font-family:system-ui,sans-serif;padding:24px;border-radius:12px;background:linear-gradient(135deg,#eef2ff,#f5f3ff);color:#1e1b4b">\n  <span style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#4f46e5">Atlas 2.0 Release</span>\n  <h2 style="margin:8px 0 6px;font-size:22px">Deterministic exports, verified by agents.</h2>\n  <p style="margin:0 0 16px;font-size:13px;color:#4338ca;line-height:1.5">Ship faster with linked workspaces, live document previews, and full audit trajectories.</p>\n  <span style="display:inline-block;padding:8px 14px;border-radius:8px;background:#4f46e5;color:#fff;font-size:12px;font-weight:600">Preview Release Notes →</span>\n</div>',
  'logs/nightly-build.log': '[02:00:01] INFO  Starting nightly build 2.0.0-rc.4\n[02:00:04] INFO  pnpm run typecheck — 0 errors (2.8s)\n[02:00:12] INFO  vitest run tests/export.test.ts — 20 passed\n[02:00:15] WARN  staging-eu-1 latency 340ms (>300ms threshold)\n[02:00:19] INFO  artifacts emitted: dist/atlas-2.0.0-rc.4.tgz (1.8 MB)\n[02:00:20] OK    Release candidate verified and ready for review',
  'cordis.yml': 'plugins:\n  dsh-core: {}\n  dsh-fs:\n    roots:\n      - /Users/you/code/atlas\n  dsh-shell:\n    sandbox: strict\n  dsh-sidebar-documentpreview:\n    formats: [code, markdown, excel, office, pdf, html, image, text]\n',
  'README.md': '# Atlas\n\nExport, billing and reporting services.\n\n## Develop\n\n```sh\npnpm install\npnpm test\n```\n',
  'package.json': '{\n  "name": "atlas",\n  "version": "2.0.0-rc.1",\n  "scripts": { "test": "vitest" }\n}\n',
}

function demoConv(): Conv {
  const t0 = now() - 3.2 * H
  const tools: Tool[] = [
    { id: 'd-t1', kind: 'todo', name: 'todo_write', target: '3', status: 'ok', ms: 30, summary: L('3 steps', '3 个步骤') },
    { id: 'd-t2', kind: 'read', name: 'read_file', target: 'tests/export.test.ts', path: 'tests/export.test.ts', status: 'ok', ms: 118, summary: L('84 lines', '84 行') },
    { id: 'd-t3', kind: 'search', name: 'search', target: 'Date.now', status: 'ok', ms: 240, hits: [{ path: 'src/export/writer.ts', line: 3, text: 'out.push({ name: f.name, at: Date.now() })' }, { path: 'src/export/index.ts', line: 9, text: 'const stamp = Date.now()' }, { path: 'tests/helpers.ts', line: 21, text: 'jest.spyOn(Date, "now")' }], summary: L('3 matches', '3 处匹配') },
    { id: 'd-t4', kind: 'edit', name: 'edit_file', target: 'src/export/writer.ts', path: 'src/export/writer.ts', status: 'ok', ms: 96, add: 5, del: 3, oldText: DIFF_OLD, newText: DIFF_NEW },
    { id: 'd-t5', kind: 'bash', name: 'shell', target: 'pnpm test export --repeat 200', command: 'pnpm test export --repeat 200', status: 'ok', ms: 48200, exit: 0, output: ' RUN  v2.1.4 ~/code/atlas\n\n ✓ tests/export.test.ts (200)\n\n Test Files  1 passed (1)\n      Tests  200 passed (200)\n   Duration  48.2s\n' },
    { id: 'd-t6', kind: 'web', name: 'web_fetch', target: 'nodejs.org/api/fs.html', url: 'https://nodejs.org/api/fs.html', title: 'File system | Node.js', status: 'failed', ms: 4100, error: L('Request timed out after 4s', '请求在 4 秒后超时') },
  ]
  const items: Item[] = [
    { id: 'd-u1', kind: 'user', at: t0, text: L('The export test fails about one run in ten. Can you find out why and fix it?', '导出测试大约每十次失败一次，能查清原因并修复吗？'), atts: [{ id: 'a1', kind: 'ref-file', name: 'tests/export.test.ts' }] },
    { id: 'd-r1', kind: 'reasoning', secs: 6, text: L('The failure rate points at timing, not logic. Fixtures that write files in the same millisecond would give a non-deterministic order.', '失败率指向时序问题而不是逻辑错误。如果夹具在同一毫秒内写入多个文件，顺序就会不确定。') },
    { id: 'd-g1', kind: 'tools', at: t0 + 2000, tools },
    { id: 'd-a1', kind: 'assistant', at: t0 + 62_000, text: L(
      'It depends on **file ordering**: the fixture writes two files in the same millisecond, so the writer output order is not stable.\n\nI made three changes:\n\n- Sort files by name before writing in `writer.ts`\n- Replace the timestamp with a sequence number\n- Assert the full order in the test\n\n```ts\nconst sorted = [...files].sort((a, b) => a.name.localeCompare(b.name))\n```\n\n| Check | Result |\n|---|---|\n| 200 repeated runs | all passed |\n| Full suite | not run |\n\nI could not reach the Node docs to confirm `localeCompare` stability across locales. Want me to run the full suite as well?',
      '问题出在**文件顺序**：夹具在同一毫秒内写入两个文件，写入输出的顺序因此不稳定。\n\n我做了三处修改：\n\n- 在 `writer.ts` 中写入前按文件名排序\n- 用序号替代时间戳\n- 在测试中断言完整顺序\n\n```ts\nconst sorted = [...files].sort((a, b) => a.name.localeCompare(b.name))\n```\n\n| 检查 | 结果 |\n|---|---|\n| 连续运行 200 次 | 全部通过 |\n| 完整测试套件 | 尚未运行 |\n\n我没能访问 Node 文档来确认 `localeCompare` 在不同区域设置下的稳定性。要不要我也跑一遍完整测试？'),
      usage: { inTok: 18400, outTok: 1260, cache: 86, secs: 64, cost: 0.042, tools: 6 } },
    { id: 'd-d1', kind: 'deliverables', at: t0 + 63_000, files: DEMO_FILES, presented: [{ name: 'export-ordering.md', kind: 'md', size: '1.2 KB', summary: L('Why the order was unstable and how it is fixed', '顺序为何不稳定以及如何修复') }] },
  ]
  const e = newExtra('DeepSeek-V4.1-Flash')
  e.todos = [{ id: 'td1', text: L('Find why the order is unstable', '找出顺序不稳定的原因'), status: 'done' }, { id: 'td2', text: L('Sort files and replace the timestamp', '排序文件并替换时间戳'), status: 'done' }, { id: 'td3', text: L('Verify over 200 runs', '连续运行 200 次验证'), status: 'done' }]
  e.ctx = 38_400; e.turns = 1; e.steps = 7; e.tokens = 19_660
  e.goal = { text: L('Keep the export test green for a week', '让导出测试保持一周全绿'), status: 'active', turns: 3, budget: 8 }
  e.jobs = [{ id: 'j1', command: 'pnpm test export --watch', status: 'running', startedAt: now() - 0.2 * H, output: ' ✓ tests/export.test.ts (1)\n Waiting for file changes…\n' }]
  e.lineage = { children: [{ id: 'sub1', name: L('Test runner', '测试执行者'), status: 'done', task: L('Run the repeated export test', '重复运行导出测试') }] }
  return { items, extra: e }
}
function planConv(): Conv {
  const t0 = now() - 0.5 * H
  const e = newExtra('Claude Sonnet 5.5'); e.planMode = true; e.ctx = 22_000; e.turns = 1
  return { items: [
    { id: 'p-u1', kind: 'user', at: t0, text: L('Plan a safe migration to usage-based billing. Do not change anything yet.', '规划一个安全的按量计费迁移方案，暂时不要改动任何内容。') },
    { id: 'p-g1', kind: 'tools', at: t0 + 1000, tools: [{ id: 'p-t1', kind: 'read', name: 'read_file', target: 'billing/schema.sql', path: 'billing/schema.sql', status: 'ok', ms: 140, summary: L('212 lines', '212 行') }, { id: 'p-t2', kind: 'search', name: 'search', target: 'invoice_line', status: 'ok', ms: 210, hits: [{ path: 'billing/schema.sql', line: 41, text: 'CREATE TABLE invoice_line (' }, { path: 'billing/export.ts', line: 17, text: 'SELECT * FROM invoice_line' }], summary: L('2 matches', '2 处匹配') }] },
    { id: 'p-pl', kind: 'plan', at: t0 + 9000, plan: { state: 'pending', title: L('Usage-based billing migration', '按量计费迁移方案'), steps: [L('Add a metered_usage table next to invoice_line', '在 invoice_line 旁新增 metered_usage 表'), L('Dual-write usage events behind a flag for one week', '在开关之后双写用量事件，持续一周'), L('Backfill 90 days and compare totals per customer', '回填 90 天数据并按客户比对总额'), L('Switch invoicing to metered usage, keep the old path for rollback', '将开票切换为按量，同时保留旧路径用于回滚')] } },
  ], extra: e }
}
let seeded = false
/** Make sure the demo sessions exist in the shared store (the shared seed is not edited). */
export function ensureConvSeed(): void {
  if (seeded) return
  seeded = true
  const have = (id: Id): boolean => store.state.c.sessions.some((x) => x.id === id)
  const mk = (id: string, en: string, zh: string, ageH: number, status: Session['status'], model: string, ws?: Id): Session => ({ id, createdAt: now() - ageH * H, updatedAt: now() - ageH * H, revision: 1, title: L(en, zh), ...(ws ? { workspaceId: ws } : {}), model, preset: L('General', '通用'), pinned: false, status, messages: [] })
  if (!have('s-demo')) store.insert('sessions', mk('s-demo', 'Fix the flaky export test', '修复不稳定的导出测试', 3.2, 'idle', 'DeepSeek-V4.1-Flash', 'ws-atlas'), 'session', L('Started a session', '开始了会话'))
  if (!have('s-plan')) store.insert('sessions', mk('s-plan', 'Billing migration plan (review)', '计费迁移方案（待评审）', 0.5, 'needs-you', 'Claude Sonnet 5.5', 'ws-atlas'), 'session', L('Started a session', '开始了会话'))
  if (!convCore.convs['s-demo']) convCore.set('s-demo', demoConv())
  if (!convCore.convs['s-plan']) convCore.set('s-plan', planConv())
}
export function getConv(id: Id): Conv | undefined {
  const cur = convCore.convs[id]
  if (cur) return cur
  const x = store.get('sessions', id)
  if (!x) return undefined
  // Derived once and kept in memory only until the first mutation.
  const c = fromSession(x)
  convCore.convs = { ...convCore.convs, [id]: c }
  return c
}

// ---------------- mutation helpers ----------------
function mut(id: Id, fn: (c: Conv) => Conv): void { const c = getConv(id); if (c) convCore.set(id, fn(c)) }
const patchExtra = (id: Id, p: Partial<Extra>): void => { mut(id, (c) => ({ ...c, extra: { ...c.extra, ...p } })) }
const pushItem = (id: Id, it: Item): void => { mut(id, (c) => ({ ...c, items: [...c.items, it] })) }
const patchItem = <K extends Item['kind']>(id: Id, itemId: Id, p: Partial<Extract<Item, { kind: K }>>): void => { mut(id, (c) => ({ ...c, items: c.items.map((i) => (i.id === itemId ? ({ ...i, ...p } as Item) : i)) })) }
const patchTool = (id: Id, itemId: Id, toolId: Id, p: Partial<Tool>): void => { mut(id, (c) => ({ ...c, items: c.items.map((i) => (i.id === itemId && i.kind === 'tools' ? { ...i, tools: i.tools.map((t) => (t.id === toolId ? { ...t, ...p } : t)) } : i)) })) }
const setTodoStatus = (id: Id, idx: number, status: Todo['status']): void => { mut(id, (c) => ({ ...c, extra: { ...c.extra, todos: c.extra.todos.map((t, i) => (i === idx ? { ...t, status } : t)) } })) }

// ---------------- scripted agent ----------------
class Cancelled extends Error {}
const runs = new Map<Id, { cancelled: boolean; timers: Set<ReturnType<typeof setTimeout>>; wake: Set<() => void> }>()
const waiters = new Map<Id, (v: unknown) => void>()
const reduced = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
function wait(id: Id, ms: number): Promise<void> {
  const run = runs.get(id)
  if (!run || run.cancelled) return Promise.reject(new Cancelled())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { run.timers.delete(timer); run.wake.delete(abort); resolve() }, reduced() ? Math.min(ms, 250) : ms)
    const abort = (): void => { clearTimeout(timer); reject(new Cancelled()) }
    run.timers.add(timer); run.wake.add(abort)
  })
}
/** Pause the script until the human decides (approval, question, plan review). */
function decision<T>(id: Id, key: string): Promise<T> {
  const run = runs.get(id)
  if (!run || run.cancelled) return Promise.reject(new Cancelled())
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => { waiters.delete(key); reject(new Cancelled()) }
    run.wake.add(abort)
    waiters.set(key, (v) => { run.wake.delete(abort); waiters.delete(key); resolve(v as T) })
  })
}
async function streamText(id: Id, itemId: Id, full: Text): Promise<void> {
  const cur = typeof full === 'string' ? { en: full, zh: full } : full
  const chunk = (s: string): string[] => s.match(/[\s\S]{1,14}/g) ?? [s]
  const en = chunk(cur.en); const zh = chunk(cur.zh)
  const n = Math.max(en.length, zh.length)
  let a = ''; let b = ''
  for (let i = 0; i < n; i++) {
    a += en[i] ?? ''; b += zh[i] ?? ''
    patchItem<'assistant'>(id, itemId, { text: { en: a, zh: b } })
    await wait(id, 38)
  }
}

interface Script { id: Id; prompt: string; planMode: boolean; permission: Permission }
const has = (s: string, re: RegExp): boolean => re.test(s.toLowerCase())
/** Does this item wait for the human (approval, question, plan or spec review)? */
export const isPending = (i: Item): boolean => (i.kind === 'approval' && i.req.state === 'pending') || (i.kind === 'question' && i.q.state === 'pending') || (i.kind === 'plan' && i.plan.state === 'pending') || (i.kind === 'spec' && i.spec.state === 'pending') || (i.kind === 'schedule' && i.draft.state === 'draft')

async function toolRow(id: Id, groupId: Id, tool: Tool, work: (patch: (p: Partial<Tool>) => void) => Promise<void> = async () => wait(id, 700)): Promise<void> {
  mut(id, (c) => ({ ...c, items: c.items.map((i) => (i.id === groupId && i.kind === 'tools' ? { ...i, tools: [...i.tools, { ...tool, status: 'running' as const }] } : i)) }))
  const t0 = performance.now()
  try { await work((p) => { patchTool(id, groupId, tool.id, p) }) } catch (e) { if (!(e instanceof Cancelled)) patchTool(id, groupId, tool.id, { status: 'failed', ms: Math.round(performance.now() - t0) }); throw e }
  patchTool(id, groupId, tool.id, { status: tool.status === 'failed' ? 'failed' : 'ok', ms: Math.round(performance.now() - t0) })
  mut(id, (c) => ({ ...c, extra: { ...c.extra, steps: c.extra.steps + 1 } }))
}
async function streamOutput(id: Id, groupId: Id, toolId: Id, lines: string[], gap = 420): Promise<void> {
  let out = ''
  for (const l of lines) { out += l + '\n'; patchTool(id, groupId, toolId, { output: out }); await wait(id, gap) }
}

async function runScript(s: Script): Promise<void> {
  const { id } = s
  const t0 = now()
  const ex = getConv(id)?.extra
  const todo = (idx: number, st: Todo['status']): void => setTodoStatus(id, idx, st)
  const reasoning = uid('r')
  pushItem(id, { id: reasoning, kind: 'reasoning', live: true, secs: 0, text: L('Looking at how the export order is produced before touching anything.', '先看导出顺序是如何产生的，再动手修改。') })
  await wait(id, 1300)
  patchItem<'reasoning'>(id, reasoning, { live: false, secs: 2 })
  patchExtra(id, { todos: [{ id: uid('td'), text: L('Find the cause', '定位原因'), status: 'doing' }, { id: uid('td'), text: L('Apply the fix', '应用修复'), status: 'todo' }, { id: uid('td'), text: L('Verify with the tests', '用测试验证'), status: 'todo' }] })
  const gid = uid('g')
  pushItem(id, { id: gid, kind: 'tools', at: now(), tools: [] })
  await toolRow(id, gid, { id: uid('t'), kind: 'read', name: 'read_file', target: 'src/export/writer.ts', path: 'src/export/writer.ts', status: 'ok', ms: 0, summary: L('64 lines', '64 行') }, async () => wait(id, 800))
  await toolRow(id, gid, { id: uid('t'), kind: 'search', name: 'search', target: 'Date.now', status: 'ok', ms: 0, summary: L('2 matches', '2 处匹配'), hits: [{ path: 'src/export/writer.ts', line: 3, text: 'out.push({ name: f.name, at: Date.now() })' }, { path: 'src/export/index.ts', line: 9, text: 'const stamp = Date.now()' }] }, async () => wait(id, 900))
  todo(0, 'done'); todo(1, 'doing')

  if (s.planMode) {
    const planId = uid('pl')
    pushItem(id, { id: planId, kind: 'plan', at: now(), plan: { state: 'pending', title: L('Make export order deterministic', '让导出顺序保持确定'), steps: [L('Sort files by name before writing', '写入前按文件名排序'), L('Replace the timestamp with a sequence number', '用序号替代时间戳'), L('Assert the full order in the test and run it 200 times', '在测试中断言完整顺序并运行 200 次')] } })
    patchExtra(id, { todos: [] })
    const verdict = await decision<{ ok: boolean; note?: string }>(id, planId)
    patchItem<'plan'>(id, planId, { plan: { ...(getConv(id)?.items.find((i) => i.id === planId) as Extract<Item, { kind: 'plan' }>).plan, state: verdict.ok ? 'approved' : 'rejected', ...(verdict.note ? { note: verdict.note } : {}) } })
    if (!verdict.ok) {
      const aid = uid('a'); pushItem(id, { id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
      await streamText(id, aid, L('Understood, I will not change anything. Tell me what to adjust in the plan and I will revise it.', '明白，我不会改动任何内容。告诉我计划里需要调整什么，我会据此修改。'))
      patchItem<'assistant'>(id, aid, { streaming: false }); return
    }
    patchExtra(id, { planMode: false })
  }

  await toolRow(id, gid, { id: uid('t'), kind: 'edit', name: 'edit_file', target: 'src/export/writer.ts', path: 'src/export/writer.ts', status: 'ok', ms: 0, add: 5, del: 3, oldText: DIFF_OLD, newText: DIFF_NEW }, async () => wait(id, 900))
  todo(1, 'done'); todo(2, 'doing')

  const wantsDeploy = has(s.prompt, /deploy|push|publish|release|部署|发布|推送/)
  const wantsAsk = has(s.prompt, /which|choose|option|ask|选|哪个|哪种/)
  if (wantsAsk) {
    const qid = uid('q')
    const aid0 = uid('a'); pushItem(id, { id: aid0, kind: 'assistant', at: now(), streaming: true, text: '' })
    await streamText(id, aid0, L('Before I continue I need two decisions.', '继续之前，我需要你做两个决定。'))
    patchItem<'assistant'>(id, aid0, { streaming: false })
    pushItem(id, { id: qid, kind: 'question', at: now(), q: { state: 'pending', answers: [null, null], questions: [
      { title: L('How should files be ordered?', '文件应该如何排序？'), free: true, options: [{ label: L('By name', '按名称'), desc: L('Stable and easy to explain', '稳定，容易解释') }, { label: L('By creation time', '按创建时间'), desc: L('Needs a sequence number for ties', '同时创建时需要序号来排序') }, { label: L('By size', '按大小') }] },
      { title: L('Should I also run the full suite?', '是否同时运行完整测试套件？'), free: false, options: [{ label: L('Yes, run everything', '是，全部运行'), desc: L('About 6 minutes', '大约 6 分钟') }, { label: L('Only the export tests', '仅导出测试') }] },
    ] } })
    await decision<string[]>(id, qid)
  }

  const bid = uid('t')
  const cmd = 'pnpm test export --repeat 20'
  await toolRow(id, gid, { id: bid, kind: 'bash', name: 'shell', target: cmd, command: cmd, status: 'ok', ms: 0, exit: 0, output: '' }, async () => {
    await streamOutput(id, gid, bid, [' RUN  v2.1.4 ~/code/atlas', '', ' ✓ tests/export.test.ts (5)', ' ✓ tests/export.test.ts (10)', ' ✓ tests/export.test.ts (20)', '', ' Test Files  1 passed (1)', '      Tests  20 passed (20)'], 380)
  })
  todo(2, 'done')

  if (wantsDeploy) {
    const apid = uid('ap')
    const cmd2 = 'git push origin fix/export-order'
    pushItem(id, { id: apid, kind: 'approval', at: now(), req: { action: L('push to origin', '推送到 origin'), target: 'origin/fix/export-order', command: cmd2, reason: L('You asked me to publish the fix, and pushing needs your approval in this mode.', '你要求发布这个修复，而在当前权限模式下推送需要你的批准。'), risk: 'risky', state: 'pending', effects: [L('Creates the remote branch fix/export-order', '创建远程分支 fix/export-order'), L('Uploads 2 commits (+7 −5 across 2 files)', '上传 2 个提交（2 个文件，+7 −5）'), L('Triggers CI on the new branch', '在新分支上触发 CI')] } })
    const v = await decision<{ ok: boolean; scope?: Scope }>(id, apid)
    if (v.ok) {
      const pid = uid('t')
      await toolRow(id, gid, { id: pid, kind: 'bash', name: 'shell', target: cmd2, command: cmd2, status: 'ok', ms: 0, exit: 0, output: '' }, async () => { await streamOutput(id, gid, pid, ['Enumerating objects: 9, done.', 'Writing objects: 100% (5/5), 612 bytes', "remote: Create a pull request for 'fix/export-order'"], 420) })
    }
  }

  const aid = uid('a')
  pushItem(id, { id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
  await streamText(id, aid, L(
    'Done. The test was order-dependent: two files written in the same millisecond swapped places.\n\n- Files are now **sorted by name** before writing\n- The timestamp became a sequence number\n- Twenty repeated runs pass\n\n```ts\nconst sorted = [...files].sort((a, b) => a.name.localeCompare(b.name))\n```\n\nThe full suite has not been run yet.',
    '完成。这个测试依赖顺序：同一毫秒内写入的两个文件会互换位置。\n\n- 写入前现在会**按文件名排序**\n- 时间戳改为序号\n- 连续运行 20 次全部通过\n\n```ts\nconst sorted = [...files].sort((a, b) => a.name.localeCompare(b.name))\n```\n\n完整测试套件尚未运行。'))
  const secs = Math.max(1, Math.round((now() - t0) / 1000))
  patchItem<'assistant'>(id, aid, { streaming: false, usage: { inTok: 11200, outTok: 640, cache: 82, secs, cost: 0.021, tools: 5 } })
  pushItem(id, { id: uid('d'), kind: 'deliverables', at: now(), files: DEMO_FILES.map((f) => ({ ...f })), presented: [{ name: 'export-ordering.md', kind: 'md', size: '1.2 KB', summary: L('Why the order was unstable and how it is fixed', '顺序为何不稳定以及如何修复') }] })
  mut(id, (c) => ({ ...c, extra: { ...c.extra, ctx: c.extra.ctx + 11840, tokens: c.extra.tokens + 11840, turns: c.extra.turns + 1, goal: c.extra.goal && c.extra.goal.status === 'active' ? { ...c.extra.goal, turns: c.extra.goal.turns + 1 } : c.extra.goal } }))
  void ex
}

/** After a decision on a seeded (script-less) session: a short continuation so the surface keeps moving. */
async function runContinuation(id: Id, summary: Text): Promise<void> {
  const aid = uid('a')
  pushItem(id, { id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
  await streamText(id, aid, summary)
  patchItem<'assistant'>(id, aid, { streaming: false, usage: { inTok: 3200, outTok: 180, cache: 74, secs: 4, cost: 0.006, tools: 0 } })
}

async function drive(id: Id, fn: () => Promise<void>): Promise<void> {
  runs.set(id, { cancelled: false, timers: new Set(), wake: new Set() })
  convCore.setLive(id, true)
  const sess = store.get('sessions', id)
  if (sess) store.update('sessions', id, { status: 'running' }, 'session', 'Running', { quiet: true })
  try { await fn() } catch (e) {
    if (e instanceof Cancelled) {
      mut(id, (c) => ({ ...c, items: [...c.items.map((i) => (i.kind === 'tools' ? { ...i, tools: i.tools.map((t) => (t.status === 'running' ? { ...t, status: 'stopped' as const } : t)) } : i.kind === 'assistant' && i.streaming ? { ...i, streaming: false } : i.kind === 'reasoning' && i.live ? { ...i, live: false } : i)), { id: uid('n'), kind: 'notice', tone: 'info', at: now(), text: L('Stopped. Nothing further will run.', '已停止，不会再继续执行。') }] }))
    } else { pushItem(id, { id: uid('n'), kind: 'notice', tone: 'danger', at: now(), text: L('The agent stopped because of an error.', '智能体因错误而停止。') }); throw e }
  } finally {
    runs.delete(id)
    convCore.setLive(id, false)
    const pending = getConv(id)?.items.some(isPending) ?? false
    if (store.get('sessions', id)) store.update('sessions', id, { status: pending ? 'needs-you' : 'idle', updatedAt: now() }, 'session', 'Idle', { quiet: true })
    // Send the next queued message.
    const q = getConv(id)?.extra.queue ?? []
    if (q[0] && !pending) { const [first, ...rest] = q; patchExtra(id, { queue: rest }); void convActions.send(id, (first as Queued).text) }
  }
}

// ---------------- actions (names follow the Remotes) ----------------
export const convActions = {
  /** `session.create` then the first prompt: returns the new session id. */
  async create(a: { text: string; workspaceId?: Id; planMode: boolean; permission: Permission; model: string; effort: Extra['effort']; atts?: Att[] }): Promise<Id> {
    const s = await actions.session.create({ text: a.text, ...(a.workspaceId ? { workspaceId: a.workspaceId } : {}) })
    store.update('sessions', s.id, { model: a.model }, 'session', 'Model', { quiet: true })
    const e = newExtra(a.model); e.planMode = a.planMode; e.permission = a.permission; e.effort = a.effort
    convCore.set(s.id, { items: [{ id: uid('u'), kind: 'user', text: a.text, at: now(), ...(a.atts?.length ? { atts: a.atts } : {}) }], extra: e })
    void drive(s.id, () => runScript({ id: s.id, prompt: a.text, planMode: a.planMode, permission: a.permission }))
    return s.id
  },
  /** `session.prompt`; queues the message when a turn is running (`session.updateQueue`). */
  async send(id: Id, text: string, atts?: Att[]): Promise<void> {
    const c = getConv(id)
    if (!c) return
    if (convCore.live.has(id) || c.items.some((i) => (i.kind === 'approval' && i.req.state === 'pending') || (i.kind === 'question' && i.q.state === 'pending'))) { patchExtra(id, { queue: [...c.extra.queue, { id: uid('qm'), text }] }); return }
    if (c.extra.flow) { await flowHooks.followUp?.(id, text, atts); return }
    const goal = text.match(/^\/goal\s+(.+)/)
    if (goal) { patchExtra(id, { goal: { text: goal[1] as string, status: 'active', turns: 0, budget: 8 } }); return }
    pushItem(id, { id: uid('u'), kind: 'user', text, at: now(), ...(atts?.length ? { atts } : {}) })
    const x = store.get('sessions', id)
    if (x) store.update('sessions', id, { updatedAt: now() }, 'session', 'Prompt', { quiet: true })
    void drive(id, () => runScript({ id, prompt: text, planMode: c.extra.planMode, permission: c.extra.permission }))
  },
  cancel(id: Id): void { const r = runs.get(id); if (!r) return; r.cancelled = true; for (const w of [...r.wake]) w(); r.wake.clear() },
  removeQueued(id: Id, qid: Id): void { mut(id, (c) => ({ ...c, extra: { ...c.extra, queue: c.extra.queue.filter((q) => q.id !== qid) } })) },
  editQueued(id: Id, qid: Id, text: string): void { mut(id, (c) => ({ ...c, extra: { ...c.extra, queue: c.extra.queue.map((q) => (q.id === qid ? { ...q, text } : q)) } })) },
  /** Interrupt the running turn and send this queued message first. */
  sendNow(id: Id, qid: Id): void {
    const q = getConv(id)?.extra.queue.find((x) => x.id === qid)
    if (!q) return
    convActions.removeQueued(id, qid); convActions.cancel(id)
    setTimeout(() => { void convActions.send(id, q.text) }, 60)
  },
  decideApproval(id: Id, itemId: Id, ok: boolean, scope: Scope = 'once'): void {
    patchItem<'approval'>(id, itemId, { req: { ...(getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'approval' }>).req, state: ok ? 'approved' : 'denied', scope, decidedAt: now() } })
    void actions.session.decideApproval(id, itemId, ok, scope === 'hour' || scope === 'always' ? scope : 'once').catch(() => undefined)
    const w = waiters.get(itemId)
    if (w) { w({ ok, scope }); return }
    void drive(id, () => runContinuation(id, ok ? L('Approved. I published the draft and the preview link is ready.', '已批准。我已发布草稿，预览链接已就绪。') : L('Understood, I did not publish anything. The draft stays in the workspace.', '明白，我没有发布任何内容。草稿仍保留在工作区里。')))
  },
  answerQuestion(id: Id, itemId: Id, answers: (string | null)[], skipped = false): void {
    patchItem<'question'>(id, itemId, { q: { ...(getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'question' }>).q, answers, state: skipped ? 'skipped' : 'answered' } })
    const w = waiters.get(itemId)
    if (w) { w(answers); return }
    void drive(id, () => runContinuation(id, L('Thanks. I saved the answer and will use it for the follow-up.', '谢谢，我已记录你的回答，后续会据此处理。')))
  },
  decidePlan(id: Id, itemId: Id, ok: boolean, note?: string): void {
    const w = waiters.get(itemId)
    if (w) { w({ ok, ...(note ? { note } : {}) }); return }
    patchItem<'plan'>(id, itemId, { plan: { ...(getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'plan' }>).plan, state: ok ? 'approved' : 'rejected', ...(note ? { note } : {}) } })
    patchExtra(id, { planMode: false })
    void drive(id, () => runContinuation(id, ok ? L('Plan approved. I will start with step 1 and report after each step.', '方案已批准。我会从第 1 步开始，并在每一步后汇报。') : L('Understood, I will revise the plan with your note.', '明白，我会根据你的备注修改方案。')))
  },
  /** Decide a spec review; the Creator script waiting on the item receives `{ ok, spec }` (the edited draft). */
  decideSpec(id: Id, itemId: Id, ok: boolean, edited?: Partial<Spec>): void {
    const cur = (getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'spec' }> | undefined)?.spec
    if (!cur) return
    const next: Spec = { ...cur, ...edited, state: ok ? 'approved' : 'rejected' }
    patchItem<'spec'>(id, itemId, { spec: next })
    const w = waiters.get(itemId)
    if (w) { w({ ok, spec: next }); return }
    void drive(id, () => runContinuation(id, ok ? L('Approved. I will continue with the next step.', '已批准，我会继续下一步。') : L('Understood, I will not go ahead.', '明白，我不会继续。')))
  },
  /** "Edit details" on a hire review: replace the drafted values shown in the review rows. */
  setSpecDraft(id: Id, itemId: Id, draft: HireDraft): void {
    const cur = (getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'spec' }> | undefined)?.spec
    if (!cur) return
    const lang = (v: Text): { en: string; zh: string } => (typeof v === 'string' ? { en: v, zh: v } : v)
    const join = (xs: Text[], f: 'en' | 'zh'): string => xs.map((x) => lang(x)[f]).join(' · ')
    const val = (en: string, zh: string): Text => ({ en, zh })
    const rows: SpecRow[] = [
      { label: val('Role', '岗位'), value: draft.roleName }, { label: val('Circle', '圈子'), value: draft.circleName }, { label: val('Purpose', '目的'), value: draft.purpose },
      { label: val('Duties', '职责'), value: val(join(draft.duties, 'en'), join(draft.duties, 'zh')) },
      { label: val('Autonomy', '自主程度'), value: draft.autonomy === 'ask' ? val('Ask before acting', '行动前先询问') : draft.autonomy === 'notify' ? val('Act, then tell me', '先行动，再告诉我') : val('Act on its own', '自主行动') },
      { label: val('Budget', '预算'), value: val(`$${draft.budget} / month`, `每月 ${draft.budget} 美元`) },
      { label: val('Probation', '试用期'), value: draft.kind === 'temporary' ? val('None (temporary)', '无（临时）') : val(`${draft.probationDays} days`, `${draft.probationDays} 天`) },
    ]
    patchItem<'spec'>(id, itemId, { spec: { ...cur, hire: draft, rows } })
  },
  /** Enable or discard an automation drafted in conversation; the script waiting on the item receives the outcome. */
  decideSchedule(id: Id, itemId: Id, ok: boolean, edited?: Partial<ScheduleDraft>): void {
    const cur = (getConv(id)?.items.find((i) => i.id === itemId) as Extract<Item, { kind: 'schedule' }> | undefined)?.draft
    if (!cur) return
    const draft: ScheduleDraft = { ...cur, ...edited, state: ok ? 'enabled' : 'discarded' }
    const w = waiters.get(itemId)
    if (w) { w({ ok, draft }); return }
    patchItem<'schedule'>(id, itemId, { draft })
  },
  setExtra: patchExtra,
  setGoal(id: Id, goal: SessionGoal | null): void { patchExtra(id, { goal }) },
  markReviewed(id: Id, itemId: Id, path: string, reviewed: boolean): void { mut(id, (c) => ({ ...c, items: c.items.map((i) => (i.id === itemId && i.kind === 'deliverables' ? { ...i, files: i.files.map((f) => (f.path === path ? { ...f, reviewed } : f)) } : i)) })) },
  killJob(id: Id, jobId: Id): void { mut(id, (c) => ({ ...c, extra: { ...c.extra, jobs: c.extra.jobs.map((j) => (j.id === jobId ? { ...j, status: 'failed' as const, output: j.output + '^C\n' } : j)) } })) },
  /** A session left in `running` by the seed starts moving when it is opened. */
  resumeIfRunning(id: Id): void {
    const x = store.get('sessions', id)
    if (!x || x.status !== 'running' || convCore.live.has(id) || x.id === 's-1' || getConv(id)?.extra.flow) return
    void drive(id, async () => { await wait(id, 900); await runContinuation(id, L('I read the invoice schema. Two tables hold line items; I would add a metered usage table next to them and dual-write for a week before switching.', '我读完了发票结构：有两张表保存明细。我会在旁边新增一张按量用量表，并在切换前双写一周。')) })
  },
  /** `workspace.deleteSession`: be-gap (no Remote deletes a session). Soft delete with the shared 8 second undo. */
  deleteSession: (id: Id) => store.call('workspace.deleteSession', { write: true }, () => store.softDelete('sessions', id, 'session')),
  /** Forks the session and copies its transcript so the branch starts from the same history. */
  fork: async (id: Id) => { const f = await actions.session.fork(id); const src = getConv(id); if (src) convCore.set(f.id, JSON.parse(JSON.stringify(src)) as Conv); return f },
}
/** Does the session have anything waiting for the human? */
export function pendingOf(c: Conv | undefined): { approval?: Extract<Item, { kind: 'approval' }>; question?: Extract<Item, { kind: 'question' }>; plan?: Extract<Item, { kind: 'plan' }>; spec?: Extract<Item, { kind: 'spec' }> } {
  if (!c) return {}
  const spec = c.items.find((i): i is Extract<Item, { kind: 'spec' }> => i.kind === 'spec' && i.spec.state === 'pending')
  const approval = c.items.find((i): i is Extract<Item, { kind: 'approval' }> => i.kind === 'approval' && i.req.state === 'pending')
  const question = c.items.find((i): i is Extract<Item, { kind: 'question' }> => i.kind === 'question' && i.q.state === 'pending')
  const plan = c.items.find((i): i is Extract<Item, { kind: 'plan' }> => i.kind === 'plan' && i.plan.state === 'pending')
  return { ...(approval ? { approval } : {}), ...(question ? { question } : {}), ...(plan ? { plan } : {}), ...(spec ? { spec } : {}) }
}

/** Late-bound handlers so the Creator scripts (`creator.ts`) can plug into this module without an import cycle. */
export const flowHooks: { followUp?: (id: Id, text: string, atts?: Att[]) => Promise<void>; resume?: (id: Id) => Promise<void> } = {}

/** Scripting kit shared with `creator.ts` and `channelRuns.ts`: transcript mutation, timing and the pause-for-human primitive. */
export const kit = {
  uid, L, now, mut, patchExtra, pushItem, patchItem, patchTool, toolRow, streamText, streamOutput, wait, decision, drive, newExtra, runContinuation, Cancelled,
  /** Session record + transcript for a scripted conversation. */
  start(id: Id, items: Item[], extra: Extra): void { convCore.set(id, { items, extra }) },
}
