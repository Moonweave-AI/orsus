/**
 * Entry, identity, settings and plugin-manager domain (flows A1–A7, H1, H2, H5).
 * Own persisted slice (`cl-v3-entry`) next to the shared store: onboarding, providers, presets, shortcuts,
 * built-in plugin config, plugin install pipeline, session expiry, desktop update. Account, plugins and settings
 * objects stay in the shared store. Every method goes through `store.call`, so latency, offline and forced errors apply.
 * Failures carry a stable code in `RemoteError.message` (`code:wrong_password`) that screens map to copy.
 */
import { useSyncExternalStore } from 'react'
import { Emitter } from '../../shared.ts'
import { store } from '../core.ts'
import { RemoteError, type Account, type Id, type Loc, type Plugin, type Settings } from '../types.ts'

export type Purpose = 'office' | 'development' | 'both'
export type ProcessLevel = 'compact' | 'standard' | 'detailed'
export type OnboardingStep = 'welcome' | 'credit' | 'purpose' | 'process' | 'done'
export type BrowserResult = 'success' | 'expired' | 'denied' | 'timeout'
export type Permission = Settings['defaultPermission']
export type OAuthProvider = 'google' | 'github' | 'apple'

export interface ModelEntry { id: string; label: string; context: number; enabled: boolean }
export type ProviderKind = 'cantilune' | 'openai' | 'anthropic' | 'deepseek' | 'openrouter' | 'custom'
export interface Provider {
  id: Id; name: string; kind: ProviderKind; baseUrl: string
  /** Last four characters of the stored key; the key itself is never readable again. */
  keyTail: string | null
  models: ModelEntry[]; defaultModelId: string | null; revision: number
}
export interface Preset { id: Id; name: string; description: string; prompt: string; model: string; permission: Permission; tools: string[]; builtin: boolean; revision: number }
export type ConfigValue = string | number | boolean | string[]
export interface InstallPlan { source: InstallSource; spec: string; name: string; version: string; publisher: string; permissions: string[]; signed: boolean; sizeKb: number }
export type InstallSource = 'package' | 'git' | 'tarball' | 'path'
export interface InstallState { phase: 'idle' | 'resolving' | 'approval' | 'installing' | 'done' | 'failed'; pct: number; plan: InstallPlan | null; error: string | null; log: string[] }
export type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'failed'

export interface EntryState {
  v: number
  onboarding: { step: OnboardingStep; purpose: Purpose | null; process: ProcessLevel | null; completed: boolean; usingOwnKey: boolean }
  bonusAcked: boolean
  checklist: { done: string[]; dismissed: boolean }
  providers: Provider[]
  presets: Preset[]
  defaultPresetId: Id
  shortcuts: Record<string, string[] | null>
  builtin: Record<string, Record<string, ConfigValue>>
  fontFamily: 'inter' | 'system' | 'serif'
  pluginConfig: Record<Id, Record<string, ConfigValue>>
  install: InstallState
  session: 'active' | 'expired'
  failedLogins: number
  lockedUntil: number | null
  handoff: { provider: OAuthProvider | 'sso'; mode: 'login' | 'register'; startedAt: number; result: BrowserResult | null } | null
  resetSent: { email: string; at: number } | null
  update: { state: UpdateState; version: string; mandatory: boolean; pct: number; notes: Loc[] }
  draft: string
}

const L = (en: string, zh: string): Loc => ({ en, zh })
const V = 2
const KEY = 'cl-v3-entry'
const now = (): number => Date.now()

// ---------------- static catalogs ----------------
export const MODELS_BY_KIND: Record<Exclude<ProviderKind, 'cantilune' | 'custom'>, ModelEntry[]> = {
  openai: [{ id: 'gpt-5.1', label: 'GPT-5.1', context: 400_000, enabled: true }, { id: 'gpt-5.1-mini', label: 'GPT-5.1 mini', context: 400_000, enabled: true }, { id: 'o4-reasoning', label: 'o4 reasoning', context: 200_000, enabled: false }],
  anthropic: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', context: 500_000, enabled: true }, { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', context: 200_000, enabled: true }],
  deepseek: [{ id: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', context: 128_000, enabled: true }, { id: 'deepseek-v4.1-pro', label: 'DeepSeek-V4.1-Pro', context: 128_000, enabled: true }],
  openrouter: [{ id: 'or/auto', label: 'Auto router', context: 200_000, enabled: true }, { id: 'or/llama-4-maverick', label: 'Llama 4 Maverick', context: 1_000_000, enabled: false }],
}
export const BASE_URLS: Record<ProviderKind, string> = { cantilune: 'https://api.cantilune.ai', openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com', deepseek: 'https://api.deepseek.com', openrouter: 'https://openrouter.ai/api/v1', custom: '' }
export const TOOL_IDS = ['read', 'edit', 'search', 'shell', 'web', 'browser', 'subagent'] as const

/** Shortcut registry: label key is `settings.sc.<id>`. `Mod` renders as ⌘ on macOS. */
export const SHORTCUT_DEFS: { id: string; group: 'general' | 'navigation' | 'session'; keys: string[] | null }[] = [
  { id: 'palette', group: 'general', keys: ['Mod+K'] }, { id: 'settings', group: 'general', keys: ['Mod+,'] }, { id: 'sidebar', group: 'general', keys: ['Mod+B'] }, { id: 'shortcuts', group: 'general', keys: ['Mod+/'] }, { id: 'theme', group: 'general', keys: null },
  { id: 'goHome', group: 'navigation', keys: ['G', 'H'] }, { id: 'goInbox', group: 'navigation', keys: ['G', 'I'] }, { id: 'goTasks', group: 'navigation', keys: ['G', 'T'] }, { id: 'goPlugins', group: 'navigation', keys: null },
  { id: 'newSession', group: 'session', keys: ['Mod+N'] }, { id: 'stop', group: 'session', keys: ['Mod+.'] }, { id: 'send', group: 'session', keys: ['Mod+Enter'] }, { id: 'plan', group: 'session', keys: ['Shift+Tab'] }, { id: 'attach', group: 'session', keys: ['Mod+U'] }, { id: 'fork', group: 'session', keys: null },
]

export interface FieldDef { key: string; type: 'select' | 'number' | 'switch' | 'segmented' | 'text' | 'secret' | 'list'; options?: string[]; min?: number; max?: number; unit?: string; danger?: string }
/** Built-in plugin settings schema (ui-settings-shell / agent-loop / subagent / web-search / cantilune-tools). */
export const BUILTIN_SCHEMA: Record<string, FieldDef[]> = {
  shell: [
    { key: 'shell', type: 'select', options: ['zsh', 'bash', 'fish', 'powershell'] }, { key: 'sandbox', type: 'segmented', options: ['strict', 'workspace', 'off'], danger: 'off' },
    { key: 'timeout', type: 'number', min: 5, max: 3600, unit: 's' }, { key: 'spill', type: 'number', min: 1, max: 512, unit: 'KB' }, { key: 'allow', type: 'list' },
  ],
  loop: [
    { key: 'maxTurns', type: 'number', min: 1, max: 200 }, { key: 'retries', type: 'number', min: 0, max: 10 }, { key: 'guard', type: 'switch' }, { key: 'compactAt', type: 'number', min: 40, max: 95, unit: '%' }, { key: 'effort', type: 'segmented', options: ['low', 'medium', 'high'] },
  ],
  subagent: [
    { key: 'parallel', type: 'number', min: 1, max: 8 }, { key: 'depth', type: 'number', min: 1, max: 4 }, { key: 'inherit', type: 'switch' }, { key: 'model', type: 'select', options: ['inherit', 'fast', 'strong'] },
  ],
  web: [
    { key: 'engine', type: 'select', options: ['builtin', 'tavily', 'brave'] }, { key: 'apiKey', type: 'secret' }, { key: 'results', type: 'number', min: 1, max: 20 }, { key: 'fetch', type: 'switch' }, { key: 'domains', type: 'list' },
  ],
  tools: TOOL_IDS.map((id) => ({ key: id, type: 'switch' as const })),
}
const BUILTIN_DEFAULTS: EntryState['builtin'] = {
  shell: { shell: 'zsh', sandbox: 'workspace', timeout: 120, spill: 64, allow: ['git *', 'pnpm *', 'ls *'] },
  loop: { maxTurns: 50, retries: 3, guard: true, compactAt: 80, effort: 'medium' },
  subagent: { parallel: 3, depth: 2, inherit: true, model: 'inherit' },
  web: { engine: 'builtin', apiKey: '', results: 8, fetch: true, domains: [] },
  tools: { read: true, edit: true, search: true, shell: true, web: true, browser: false, subagent: true },
}

export interface PluginMeta { category: 'integrations' | 'data' | 'productivity' | 'dev'; downloads: number; permissions: string[]; readme: Loc; config: { key: string; label: Loc; type: 'text' | 'secret' | 'select' | 'switch' | 'number'; options?: string[]; def: ConfigValue; help?: Loc }[]; updated: string }
const P = (category: PluginMeta['category'], downloads: number, permissions: string[], en: string, zh: string, config: PluginMeta['config'] = [], updated = '2026-10-28'): PluginMeta => ({ category, downloads, permissions, readme: L(en, zh), config, updated })
export const PLUGIN_META: Record<string, PluginMeta> = {
  'pl-github': P('dev', 48200, ['network:github.com', 'read:workspace'], 'Reads issues and pull requests, summarizes review threads and opens reviews as an agent. Works with GitHub.com and Enterprise.', '读取议题与 PR，总结评审讨论，并以智能体身份发起评审。支持 GitHub.com 与企业版。', [{ key: 'host', label: L('Host', '主机'), type: 'text', def: 'github.com' }, { key: 'token', label: L('Access token', '访问令牌'), type: 'secret', def: '', help: L('Stored in the OS keychain.', '保存在系统钥匙串。') }, { key: 'reviews', label: L('Allow agents to open reviews', '允许智能体发起评审'), type: 'switch', def: true }]),
  'pl-linear': P('productivity', 12900, ['network:linear.app', 'write:tasks'], 'Two-way sync between Space tasks and Linear issues, with status mapping.', '在 Space 任务与 Linear 议题之间双向同步，并映射状态。', [{ key: 'team', label: L('Team key', '团队标识'), type: 'text', def: 'ATL' }, { key: 'direction', label: L('Direction', '方向'), type: 'select', options: ['both', 'import', 'export'], def: 'both' }]),
  'pl-slack': P('integrations', 21300, ['network:slack.com', 'write:channels'], 'Mirrors Space channels into Slack and posts approvals as actionable messages.', '把 Space 频道镜像到 Slack，并将审批以可操作消息发出。', [{ key: 'channel', label: L('Default channel', '默认频道'), type: 'text', def: '#atlas' }]),
  'pl-stripe': P('data', 9800, ['network:stripe.com'], 'Read-only payouts, invoices and disputes for finance agents. Never writes to Stripe.', '为财务智能体提供只读的结算、发票与争议数据，绝不写入 Stripe。', [{ key: 'key', label: L('Restricted key', '受限密钥'), type: 'secret', def: '' }]),
  'pl-voice': P('productivity', 7400, ['device:microphone'], 'Dictate prompts with on-device speech recognition. Audio never leaves the machine.', '使用设备端语音识别口述提示词，音频不会离开本机。', [{ key: 'lang', label: L('Language', '语言'), type: 'select', options: ['auto', 'en', 'zh'], def: 'auto' }]),
  'pl-notion': P('productivity', 15600, ['network:notion.so', 'write:pages'], 'Imports pages and databases from Notion, keeping hierarchy and properties.', '从 Notion 导入页面与数据库，保留层级与属性。'),
  'pl-figma': P('integrations', 11100, ['network:figma.com', 'read:files'], 'Reads Figma frames and comments so agents can implement designs.', '读取 Figma 画板与评论，让智能体据此实现设计。'),
  'pl-sentry': P('dev', 8700, ['network:sentry.io'], 'Triage Sentry issues: group, assign and open a fix task per regression.', '分诊 Sentry 问题：聚合、分派，并为每个回归创建修复任务。'),
  'pl-calendar': P('productivity', 18800, ['network:calendar', 'write:planner'], 'Two-way calendar sync with the Planner for Google and Outlook calendars.', '规划与 Google、Outlook 日历双向同步。'),
  'pl-pdf': P('data', 6200, ['read:workspace'], 'Extract text, tables and forms from PDFs and scanned documents.', '从 PDF 与扫描件中提取文本、表格与表单。'),
  'pl-jira': P('productivity', 9100, ['network:atlassian.net', 'write:tasks'], 'Sync tasks with Jira projects and map workflows.', '与 Jira 项目同步任务并映射工作流。'),
  'pl-postgres': P('data', 5300, ['network:database', 'read:data'], 'Browse schemas and run read-only queries from agent sessions.', '在智能体会话中浏览表结构并运行只读查询。', [{ key: 'dsn', label: L('Connection string', '连接串'), type: 'secret', def: '' }]),
}
const EXTRA_PLUGINS: { id: string; name: string; en: string; zh: string; version: string; author: string }[] = [
  { id: 'pl-figma', name: 'Figma reader', en: 'Read frames and comments from Figma.', zh: '读取 Figma 画板与评论。', version: '0.6.1', author: 'Moonloom' },
  { id: 'pl-sentry', name: 'Sentry triage', en: 'Group and assign Sentry issues.', zh: '聚合并分派 Sentry 问题。', version: '0.3.0', author: 'Community' },
  { id: 'pl-calendar', name: 'Calendar sync', en: 'Sync the Planner with Google and Outlook.', zh: '规划与 Google、Outlook 同步。', version: '1.2.0', author: 'Moonloom' },
  { id: 'pl-pdf', name: 'PDF toolkit', en: 'Extract text and tables from PDFs.', zh: '提取 PDF 文本与表格。', version: '0.9.4', author: 'Community' },
  { id: 'pl-jira', name: 'Jira sync', en: 'Sync tasks with Jira projects.', zh: '与 Jira 项目同步任务。', version: '0.8.2', author: 'Community' },
  { id: 'pl-postgres', name: 'Postgres explorer', en: 'Browse schemas, run read-only queries.', zh: '浏览表结构，运行只读查询。', version: '0.4.7', author: 'Moonloom' },
]
/** Adds market-only packages to the shared plugin list once and marks seeded enabled market plugins as installed. */
export function ensureCatalog(): void {
  const have = new Set(store.state.c.plugins.map((p) => p.id))
  const t = now()
  const extras: Plugin[] = EXTRA_PLUGINS.filter((e) => !have.has(e.id)).map((e) => ({ id: e.id, createdAt: t, updatedAt: t, revision: 1, name: e.name, desc: L(e.en, e.zh), kind: 'market', enabled: false, version: e.version, author: e.author }))
  const normalized = store.state.c.plugins.map((p) => (p.kind === 'market' && p.enabled ? { ...p, kind: 'installed' as const } : p))
  const changed = extras.length > 0 || normalized.some((p, i) => p !== store.state.c.plugins[i])
  if (changed) store.patchRoot({ c: { ...store.state.c, plugins: [...normalized, ...extras] } })
}

// ---------------- seed + core ----------------
function seed(): EntryState {
  const t = now()
  void t
  return {
    v: V,
    onboarding: { step: 'welcome', purpose: null, process: null, completed: false, usingOwnKey: false },
    bonusAcked: false,
    checklist: { done: [], dismissed: false },
    providers: [
      { id: 'prov-cantilune', name: 'Cantilune', kind: 'cantilune', baseUrl: BASE_URLS.cantilune, keyTail: null, models: [{ id: 'cantilune-flash', label: 'Cantilune Flash', context: 128_000, enabled: true }, { id: 'cantilune-pro', label: 'Cantilune Pro', context: 256_000, enabled: true }], defaultModelId: 'cantilune-flash', revision: 1 },
      { id: 'prov-deepseek', name: 'DeepSeek', kind: 'deepseek', baseUrl: BASE_URLS.deepseek, keyTail: '3f2a', models: MODELS_BY_KIND.deepseek.map((m) => ({ ...m })), defaultModelId: 'deepseek-v4.1-flash', revision: 1 },
    ],
    presets: [
      { id: 'pr-general', name: 'General', description: 'Balanced assistant for everyday work.', prompt: '', model: 'inherit', permission: 'workspace-write', tools: ['read', 'edit', 'search', 'shell', 'web', 'subagent'], builtin: true, revision: 1 },
      { id: 'pr-research', name: 'Researcher', description: 'Reads and cites; never edits files.', prompt: 'Prefer primary sources. Cite every claim.', model: 'strong', permission: 'read-only', tools: ['read', 'search', 'web', 'browser'], builtin: true, revision: 1 },
      { id: 'pr-review', name: 'Code reviewer', description: 'Reviews diffs and leaves comments.', prompt: 'Review for correctness first, then style.', model: 'strong', permission: 'auto-review', tools: ['read', 'search', 'shell'], builtin: true, revision: 1 },
      { id: 'pr-support', name: 'Support triage', description: 'Answers customers with the team voice.', prompt: 'Be warm, brief and exact. Escalate refunds over $100.', model: 'fast', permission: 'read-only', tools: ['read', 'search', 'web'], builtin: false, revision: 3 },
    ],
    defaultPresetId: 'pr-general',
    shortcuts: Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.keys])),
    builtin: JSON.parse(JSON.stringify(BUILTIN_DEFAULTS)) as EntryState['builtin'],
    fontFamily: 'inter',
    pluginConfig: {},
    install: { phase: 'idle', pct: 0, plan: null, error: null, log: [] },
    session: 'active', failedLogins: 0, lockedUntil: null, handoff: null, resetSent: null,
    update: { state: 'idle', version: '0.2.2', mandatory: false, pct: 0, notes: [L('Faster session restore on large workspaces.', '大型工作区的会话恢复更快。'), L('Fixes a crash when closing the terminal during a run.', '修复运行中关闭终端导致的崩溃。'), L('New: Space member sign-in with SSO.', '新增：支持 SSO 的 Space 成员登录。')] },
    draft: 'Follow up with Priya about the Atlas launch checklist: confirm the status page copy, the rollback owner, and who is on call on Friday.',
  }
}

class EntryCore extends Emitter {
  state: EntryState
  constructor() {
    super()
    let s: EntryState | null = null
    try { const raw = localStorage.getItem(KEY); if (raw) { const p = JSON.parse(raw) as EntryState; if (p.v === V) s = p } } catch (e) { void e /* unreadable snapshot: reseed */ }
    this.state = s ?? seed()
  }
  set(patch: Partial<EntryState>): void {
    this.state = { ...this.state, ...patch }
    try { localStorage.setItem(KEY, JSON.stringify(this.state)) } catch (e) { void e /* quota: in-memory only */ }
    this.emit()
  }
  reset(): void { this.set(seed()) }
}
export const entry = new EntryCore()
export function useEntry<T>(sel: (s: EntryState) => T): T { return useSyncExternalStore(entry.subscribe, () => sel(entry.state)) }

const W = <T>(m: string, fn: () => T): Promise<T> => store.call(m, { write: true }, fn)
const R = <T>(m: string, fn: () => T): Promise<T> => store.call(m, { write: false }, fn)
const fail = (code: string): never => { throw new RemoteError('error', `code:${code}`) }
const e = (): EntryState => entry.state
const demoAccount = (patch: Partial<Account> = {}): Account => ({ id: 'acc-lin', name: 'Lin Zhou', email: 'lin@moonloom.dev', handle: '@linzhou', hue: 255, plan: 'Team', credit: 182.4, used: 6420, limit: 10000, resetsInDays: 23, provider: 'password', ...patch })
/** Stable error code of a failed simulated call (`code:wrong_password` → `wrong_password`). */
export function errorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'RemoteError') {
    const r = err as RemoteError
    if (r.message.startsWith('code:')) return r.message.slice(5)
    return r.kind
  }
  return 'error'
}
export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3 | 4; rules: { len: boolean; mix: boolean; digit: boolean; common: boolean } } {
  const rules = { len: pw.length >= 10, mix: /[a-z]/.test(pw) && /[A-Z]/.test(pw), digit: /\d/.test(pw) || /[^A-Za-z0-9]/.test(pw), common: pw.length > 0 && !/^(password|12345678|qwerty|letmein)/i.test(pw) }
  const score = pw.length === 0 ? 0 : Math.min(4, (rules.len ? 1 : 0) + (rules.mix ? 1 : 0) + (rules.digit ? 1 : 0) + (rules.common && pw.length >= 6 ? 1 : 0)) as 0 | 1 | 2 | 3 | 4
  return { score, rules }
}
export function formatBinding(b: string[]): string[] {
  const sym: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Enter: '↵', Tab: '⇥', Escape: 'Esc' }
  return b.flatMap((part) => part.split('+').map((k) => sym[k] ?? k.toUpperCase()))
}

// ---------------- actions ----------------
export const entryActions = {
  entry: {
    reset: () => { entry.reset() },
    setOnboarding: (patch: Partial<EntryState['onboarding']>) => { entry.set({ onboarding: { ...e().onboarding, ...patch } }) },
    setChecklist: (patch: Partial<EntryState['checklist']>) => { entry.set({ checklist: { ...e().checklist, ...patch } }) },
    markChecklist: (id: string, done: boolean) => { const set = new Set(e().checklist.done); if (done) set.add(id); else set.delete(id); entry.set({ checklist: { ...e().checklist, done: [...set] } }) },
    setDraft: (draft: string) => { entry.set({ draft }) },
    setFontFamily: (fontFamily: EntryState['fontFamily']) => { entry.set({ fontFamily }) },
  },
  accountFlow: {
    signIn: (a: { email: string; password: string }) => W('account.signInWithPassword', () => {
      const st = e()
      if (st.lockedUntil && st.lockedUntil > now()) fail('rate_limited')
      if (a.password === 'locked') { entry.set({ failedLogins: 5, lockedUntil: now() + 30_000 }); fail('rate_limited') }
      if (a.password === 'wrong' || a.password.length < 4) {
        const failed = st.failedLogins + 1
        entry.set({ failedLogins: failed, lockedUntil: failed >= 5 ? now() + 30_000 : null })
        fail(failed >= 5 ? 'rate_limited' : 'wrong_password')
      }
      entry.set({ failedLogins: 0, lockedUntil: null, session: 'active' })
      store.patchRoot({ account: demoAccount({ email: a.email || 'lin@moonloom.dev' }) })
    }),
    register: (a: { email: string; password: string }) => W('account.register', () => {
      if (!/^\S+@\S+\.\S+$/.test(a.email)) fail('bad_email')
      if (a.email.startsWith('taken')) fail('email_taken')
      if (passwordStrength(a.password).score < 3) fail('weak_password')
      const name = a.email.split('@')[0] ?? 'You'
      store.patchRoot({ account: demoAccount({ name: name.charAt(0).toUpperCase() + name.slice(1), email: a.email, handle: '@' + name, plan: 'Free', credit: 5, used: 0, limit: 1000, resetsInDays: 30 }) })
      entry.set({ session: 'active', onboarding: { ...e().onboarding, completed: false, step: 'welcome', usingOwnKey: false }, bonusAcked: false })
    }),
    startSignIn: (provider: OAuthProvider | 'sso', mode: 'login' | 'register') => W('account.startOAuth', () => { entry.set({ handoff: { provider, mode, startedAt: now(), result: null } }) }),
    /** Test hook for the lab: the browser reports back. */
    browserResult: (result: BrowserResult) => { const h = e().handoff; if (h) entry.set({ handoff: { ...h, result } }) },
    finishSignIn: () => W('account.completeOAuth', () => {
      const h = e().handoff
      const provider = (h?.provider === 'sso' ? 'password' : h?.provider) ?? 'google'
      const isNew = h?.mode === 'register'
      store.patchRoot({ account: demoAccount({ provider, ...(isNew ? { plan: 'Free' as const, credit: 5, used: 0, limit: 1000, resetsInDays: 30, name: 'New member', email: 'you@gmail.com', handle: '@you' } : {}) }) })
      entry.set({ handoff: null, session: 'active' })
    }),
    cancelSignIn: () => { entry.set({ handoff: null }); return Promise.resolve() },
    requestPasswordReset: (email: string) => W('account.requestPasswordReset', () => { if (!/^\S+@\S+\.\S+$/.test(email)) fail('bad_email'); entry.set({ resetSent: { email, at: now() } }) }),
    resetPassword: (a: { token: string; password: string }) => W('account.resetPassword', () => { if (a.token === 'expired') fail('link_expired'); if (passwordStrength(a.password).score < 3) fail('weak_password') }),
    ackBonusNotified: () => W('account.ackBonusNotified', () => { entry.set({ bonusAcked: true }) }),
    expireSession: () => { entry.set({ session: 'expired' }) },
    reauth: (password: string) => W('account.signInWithPassword', () => { if (password === 'wrong' || password.length < 4) fail('wrong_password'); entry.set({ session: 'active' }) }),
    usageReport: (days: 7 | 30) => R('account.usageReport', () => {
      const a = store.state.account
      if (!a || a.used === 0) return { days: [] as { day: number; tokens: number }[], total: 0, models: [] as { name: string; tokens: number }[] }
      const all = Array.from({ length: 30 }, (_, i) => ({ day: i, tokens: Math.round(52000 + Math.sin(i / 2.4) * 24000 + (i % 7 === 0 ? -30000 : 0) + i * 700) }))
      const list = all.slice(30 - days)
      return { days: list, total: list.reduce((n, d) => n + d.tokens, 0), models: [{ name: 'DeepSeek-V4.1-Flash', tokens: 3120000 }, { name: 'Cantilune Pro', tokens: 1480000 }, { name: 'Claude Haiku 4.5', tokens: 610000 }] }
    }),
  },
  spaceAuth: {
    login: (a: { name: string; password: string }) => W('space.login', () => {
      if (a.name.trim().toLowerCase() === 'nobody') fail('unknown_member')
      if (a.password === 'wrong' || a.password.length < 4) fail('wrong_password')
      if (a.password === 'locked') fail('rate_limited')
      store.patchRoot({ account: store.state.account ?? demoAccount({ provider: 'password', name: a.name.trim() || 'Member' }) })
    }),
    loginSaml: () => W('space.loginSaml', () => { entry.set({ handoff: { provider: 'sso', mode: 'login', startedAt: now(), result: null } }) }),
    localOwner: () => R('space.spaceMemberSearch/localOwner', () => ({ id: 'm-lin', name: 'Lin Zhou', role: 'owner' as const })),
  },
  models: {
    testConnection: (a: { kind: ProviderKind; baseUrl: string; apiKey: string }) => W('settings.testProvider', () => {
      if (a.kind !== 'cantilune' && a.apiKey.trim() === '') fail('key_missing')
      if (/^(bad|invalid)/i.test(a.apiKey.trim())) fail('key_invalid')
      if (a.kind === 'custom' && !/^https?:\/\//.test(a.baseUrl.trim())) fail('bad_url')
      if (a.kind === 'custom') return { models: /nolist/.test(a.baseUrl) ? [] : [{ id: 'custom-chat', label: 'custom-chat', context: 32_000, enabled: true }, { id: 'custom-large', label: 'custom-large', context: 128_000, enabled: true }] as ModelEntry[] }
      return { models: (a.kind === 'cantilune' ? [] : MODELS_BY_KIND[a.kind]).map((m) => ({ ...m })) }
    }),
    saveProvider: (p: Omit<Provider, 'revision' | 'keyTail'> & { apiKey?: string }, expectedRevision?: number) => W('settings.update', () => {
      const cur = e().providers.find((x) => x.id === p.id)
      if (cur && expectedRevision != null && cur.revision !== expectedRevision) throw new RemoteError('conflict', 'Provider changed', cur)
      if (p.name.trim() === '') fail('name_missing')
      if (!cur && !p.apiKey?.trim() && p.kind !== 'cantilune') fail('key_missing')
      const enabled = p.models.filter((m) => m.enabled)
      const next: Provider = { id: p.id, name: p.name.trim(), kind: p.kind, baseUrl: p.baseUrl, models: p.models, defaultModelId: p.defaultModelId && enabled.some((m) => m.id === p.defaultModelId) ? p.defaultModelId : (enabled[0]?.id ?? null), keyTail: p.apiKey?.trim() ? p.apiKey.trim().slice(-4) : (cur?.keyTail ?? null), revision: (cur?.revision ?? 0) + 1 }
      entry.set({ providers: cur ? e().providers.map((x) => (x.id === p.id ? next : x)) : [...e().providers, next] })
      return next
    }),
    removeProvider: (id: Id) => W('settings.update', () => { const cur = e().providers.find((x) => x.id === id); entry.set({ providers: e().providers.filter((x) => x.id !== id) }); return cur ?? null }),
    restoreProvider: (p: Provider) => W('settings.update', () => { entry.set({ providers: [...e().providers, p] }) }),
    setDefault: (providerId: Id, modelId: string) => W('settings.update', () => {
      const p = e().providers.find((x) => x.id === providerId)
      const m = p?.models.find((x) => x.id === modelId)
      if (!p || !m) fail('model_missing')
      entry.set({ providers: e().providers.map((x) => (x.id === providerId ? { ...x, defaultModelId: modelId } : x)) })
      store.patchRoot({ settings: { ...store.state.settings, defaultModel: m?.label ?? store.state.settings.defaultModel } })
    }),
  },
  presets: {
    save: (p: Omit<Preset, 'revision' | 'builtin'> & { id?: Id }, expectedRevision?: number) => W('settings.update', () => {
      if (p.name.trim() === '') fail('name_missing')
      const cur = p.id ? e().presets.find((x) => x.id === p.id) : undefined
      if (cur?.builtin) fail('builtin_readonly')
      if (cur && expectedRevision != null && cur.revision !== expectedRevision) throw new RemoteError('conflict', 'Preset changed', cur)
      const next: Preset = { ...p, id: cur?.id ?? store.nextId('pr'), name: p.name.trim(), builtin: false, revision: (cur?.revision ?? 0) + 1 }
      entry.set({ presets: cur ? e().presets.map((x) => (x.id === cur.id ? next : x)) : [...e().presets, next] })
      return next
    }),
    duplicate: (id: Id) => W('settings.update', () => { const cur = e().presets.find((x) => x.id === id); if (!cur) fail('missing'); const next: Preset = { ...(cur as Preset), id: store.nextId('pr'), name: `${cur?.name ?? ''} copy`, builtin: false, revision: 1 }; entry.set({ presets: [...e().presets, next] }); return next }),
    remove: (id: Id) => W('settings.update', () => { const cur = e().presets.find((x) => x.id === id); if (cur?.builtin) fail('builtin_readonly'); entry.set({ presets: e().presets.filter((x) => x.id !== id), defaultPresetId: e().defaultPresetId === id ? 'pr-general' : e().defaultPresetId }); return cur ?? null }),
    restore: (p: Preset) => W('settings.update', () => { entry.set({ presets: [...e().presets, p] }) }),
    setDefault: (id: Id) => W('settings.update', () => { entry.set({ defaultPresetId: id }) }),
  },
  shortcuts: {
    set: (id: string, keys: string[] | null) => W('settings.update', () => { entry.set({ shortcuts: { ...e().shortcuts, [id]: keys } }) }),
    resetAll: () => W('settings.update', () => { entry.set({ shortcuts: Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.keys])) }) }),
  },
  pluginSettings: {
    update: (tab: string, patch: Record<string, ConfigValue>) => W('settings.update', () => {
      const schema = BUILTIN_SCHEMA[tab] ?? []
      for (const [k, v] of Object.entries(patch)) {
        const f = schema.find((x) => x.key === k)
        if (f?.type === 'number' && typeof v === 'number' && ((f.min != null && v < f.min) || (f.max != null && v > f.max))) fail('out_of_range')
      }
      entry.set({ builtin: { ...e().builtin, [tab]: { ...e().builtin[tab], ...patch } } })
    }),
  },
  pluginMarket: {
    search: (q: string) => R('pluginMarket.search', () => { ensureCatalog(); const s = q.trim().toLowerCase(); return store.state.c.plugins.filter((p) => p.kind !== 'builtin' && !p.deletedAt && (!s || p.name.toLowerCase().includes(s) || (typeof p.desc === 'string' ? p.desc : p.desc.en + p.desc.zh).toLowerCase().includes(s))) }),
    /** Fastest registry mirror (pluginRegistryProbe.fastest). */
    fastestMirror: () => R('pluginRegistryProbe.fastest', () => ({ id: 'mirror-cn', label: 'cn-mirror.cantilune.ai', ms: 38 })),
  },
  pluginInstall: {
    /** Resolve a source and ask for approval. */
    resolve: (source: InstallSource, spec: string) => {
      entry.set({ install: { phase: 'resolving', pct: 0, plan: null, error: null, log: [] } })
      return W('pluginManager.resolve', () => {
        const s = spec.trim()
        if (s === '') { entry.set({ install: { ...e().install, phase: 'idle' } }); fail('spec_missing') }
        if (/notfound/i.test(s)) { entry.set({ install: { ...e().install, phase: 'idle' } }); fail('not_found') }
        const base = s.split(/[/@:#]/).filter(Boolean).pop() ?? 'plugin'
        const name = base.replace(/\.(tgz|tar\.gz)$/, '').replace(/^cantilune-plugin-/, '')
        const plan: InstallPlan = { source, spec: s, name: name.charAt(0).toUpperCase() + name.slice(1), version: '0.1.0', publisher: source === 'package' ? 'registry.cantilune.ai' : source === 'git' ? 'git host (unsigned)' : 'local file (unsigned)', permissions: ['network:*', 'read:workspace', 'write:settings'], signed: source === 'package', sizeKb: 412 }
        entry.set({ install: { phase: 'approval', pct: 0, plan, error: null, log: [] } })
        return plan
      })
    },
    approve: () => W('pluginManager.install', () => {
      const plan = e().install.plan
      if (!plan) fail('no_plan')
      entry.set({ install: { ...e().install, phase: 'installing', pct: 4, log: ['resolve'] } })
      const steps = ['download', 'verify', 'build', 'activate']
      let i = 0
      const timer = setInterval(() => {
        i++
        const cur = e().install
        if (cur.phase !== 'installing') { clearInterval(timer); return }
        if (/fail/i.test(plan?.spec ?? '') && i === 3) { clearInterval(timer); entry.set({ install: { ...cur, phase: 'failed', error: 'build_failed', log: [...cur.log, 'build'] } }); return }
        if (i > steps.length) {
          clearInterval(timer)
          const t = now()
          const id = 'pl-' + (plan?.name ?? 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-')
          const exists = store.state.c.plugins.some((p) => p.id === id)
          if (!exists) store.patchRoot({ c: { ...store.state.c, plugins: [...store.state.c.plugins, { id, createdAt: t, updatedAt: t, revision: 1, name: plan?.name ?? 'Plugin', desc: L('Installed from ' + (plan?.source ?? 'package') + '.', '从' + (plan?.source ?? 'package') + '安装。'), kind: 'installed', enabled: true, version: plan?.version ?? '0.1.0', author: plan?.publisher ?? '' }] } })
          else store.update('plugins', id, { kind: 'installed', enabled: true }, 'plugin', 'Installed')
          entry.set({ install: { ...e().install, phase: 'done', pct: 100, log: [...cur.log, 'activate'] } })
          return
        }
        entry.set({ install: { ...cur, pct: Math.min(96, Math.round((i / (steps.length + 1)) * 100)), log: [...cur.log, steps[i - 1] ?? ''] } })
      }, 700)
    }),
    cancel: () => { entry.set({ install: { phase: 'idle', pct: 0, plan: null, error: null, log: [] } }) },
  },
  pluginConfig: {
    update: (id: Id, patch: Record<string, ConfigValue>) => W('pluginManager.configure', () => { entry.set({ pluginConfig: { ...e().pluginConfig, [id]: { ...e().pluginConfig[id], ...patch } } }) }),
    uninstall: (id: Id) => W('pluginManager.removeBundle', () => { const p = store.get('plugins', id); if (!p) fail('missing'); store.update('plugins', id, { kind: 'market', enabled: false }, 'plugin', L('Removed', '已移除')); return p }),
    reinstall: (id: Id, enabled: boolean) => W('pluginManager.install', () => { store.update('plugins', id, { kind: 'installed', enabled }, 'plugin', L('Restored', '已恢复')) }),
  },
  desktop: {
    checkForUpdates: () => {
      entry.set({ update: { ...e().update, state: 'checking' } })
      return R('desktop.checkForUpdates', () => { entry.set({ update: { ...e().update, state: 'available', pct: 0 } }) })
    },
    downloadUpdate: () => {
      entry.set({ update: { ...e().update, state: 'downloading', pct: 3 } })
      return W('desktop.downloadUpdate', () => {
        const timer = setInterval(() => {
          const u = e().update
          if (u.state !== 'downloading') { clearInterval(timer); return }
          const pct = Math.min(100, u.pct + 12)
          entry.set({ update: { ...u, pct, state: pct >= 100 ? 'ready' : 'downloading' } })
          if (pct >= 100) clearInterval(timer)
        }, 450)
      })
    },
    setUpdate: (patch: Partial<EntryState['update']>) => { entry.set({ update: { ...e().update, ...patch } }) },
  },
}
