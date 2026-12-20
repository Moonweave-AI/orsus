/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Seed one isolated DSH home with unified Design Lab v7 demo data across People, Work, Knowledge, Comms, Inbox,
 * Sessions, Customize, Settings, and Goals, plus Desktop/Web profile manifests wired to `org-system-profile`.
 *
 * Usage: `node --import tsx/esm scripts/seed-v7-demo.ts --home <empty directory> --password <owner password>`
 *
 * Refuses the default home (`~/.dsh` / `ORSUS_HOME`) and any home that already holds a Space.
 * @module scripts/seed-v7-demo
 */

import { execFile } from 'node:child_process'
import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as storageSqlite from '@moonweaveai/orsus-storage-sqlite'
import * as storageDomain from '@moonweaveai/orsus-storage-domain'
import {
  SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader,
} from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SessionProjectionCache from '@moonweaveai/orsus-session-projection-cache'
import SessionTitleService from '@moonweaveai/orsus-session-title'
import type {} from '@moonweaveai/orsus-tool-todo'
import * as sessionPersistenceJsonl from '@moonweaveai/orsus-session-persistence-jsonl'
import { MessageId, ToolCallId } from '@moonweaveai/orsus-llm/brand'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import * as resident from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, type MemberRef, type PluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import * as humanInbox from '@moonweaveai/orsus-experimental-human-inbox'
import * as agentBus from '@moonweaveai/orsus-experimental-agent-bus'
import * as spaceChat from '@moonweaveai/orsus-experimental-space-chat'
import * as autonomy from '@moonweaveai/orsus-experimental-autonomy'
import * as automations from '@moonweaveai/orsus-experimental-automations'
import * as org from '@moonweaveai/orsus-experimental-org'
import * as objectives from '@moonweaveai/orsus-experimental-objectives'
import { GoalsDomain } from '@moonweaveai/orsus-experimental-client-ui-goals-dashboards'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as peoplePlugin from '@moonweaveai/orsus-experimental-workspace-people'
import * as workPlugin from '@moonweaveai/orsus-experimental-workspace-work'
import * as knowledgePlugin from '@moonweaveai/orsus-experimental-workspace-knowledge'
import * as commsPlugin from '@moonweaveai/orsus-experimental-workspace-comms'
import { resolveCanonicalMemoryScopes } from '@moonweaveai/orsus-experimental-memory'
import { OrsusMemoryEnginePlugin } from '@moonweaveai/orsus-experimental-memory-pipeline'
import { parseDemoSeedArgs } from './seed-demo-helpers.ts'
import { DEMO_SKILLS, DEMO_TEAMS } from './seed-people-demo.ts'
import { seedSteps } from './seed-work-demo.ts'
import { DEMO_DOCS, DEMO_FILES } from './seed-knowledge-demo.ts'
import { DEMO_AGENTS as COMMS_AGENTS, DEMO_CONVERSATIONS, DEMO_HUMANS } from './seed-comms-demo.ts'

const DAY_MS = 86_400_000
const MIN_MS = 60_000
const execFileAsync = promisify(execFile)
const ORG_PROFILE_PKG = '@moonweaveai/orsus-experimental-org-system-profile'
const ORG_PROFILE_DIR = resolve(import.meta.dirname, '..', 'packages', 'experimental', 'org-system-profile')

/** Summary counts returned after seeding a v7 demo home. */
export interface SeedV7Summary {
  readonly spaceId: string
  readonly people: number
  readonly teams: number
  readonly roles: number
  readonly workActions: number
  readonly docs: number
  readonly files: number
  readonly conversations: number
  readonly goals: number
  readonly sessions: number
  readonly inboxItems: number
  readonly memories: number
}

interface AgentSeedSpec {
  readonly key: string
  readonly name: string
  readonly model: string
  readonly roleTitle: string
  readonly about?: string
  readonly prompt?: string
  readonly accountabilities?: readonly string[]
  readonly skills?: readonly string[]
  readonly duties?: readonly { readonly id: string; readonly text: string; readonly cadence: string; readonly on: boolean }[]
  readonly perms?: Readonly<Record<string, 'read' | 'ask' | 'write'>>
  readonly retired?: boolean
}

const V7_AGENTS: readonly AgentSeedSpec[] = [
  {
    key: 'scout',
    name: 'Scout',
    model: 'Sonnet 5.5',
    roleTitle: 'Researcher',
    about: 'Checks competitors, prices and market data',
    prompt: 'You are Acme’s researcher. Verify before concluding and cite a source link for every claim; present prices and data in tables; state your confidence when unsure instead of guessing. Finish with a three-sentence summary for the owner.',
    accountabilities: ['Track competitor pricing and launches', 'Publish weekly market briefs with source citations'],
    skills: ['market-research', 'pricing-benchmark'],
    duties: [
      { id: 'd1', text: 'Summarize competitor price changes every Monday', cadence: 'weekly', on: true },
      { id: 'd2', text: 'Brief one page when a new competitor appears', cadence: 'event', on: true },
    ],
    perms: { content: 'write', terminal: 'ask', web: 'write', browser: 'ask', github: 'read', calendar: 'write', agents: 'ask' },
  },
  {
    key: 'atlas',
    name: 'Atlas',
    model: 'Opus 5',
    roleTitle: 'Engineering lead',
    about: 'Owns code, review and releases',
    prompt: 'You are the engineering lead. Keep changes minimal, write the failing test first, and always request approval before pushing to main. Use conventional commit messages.',
    accountabilities: ['Own authentication and core reliability', 'Review pull requests and guard release quality'],
    skills: ['git-review', 'vitest-debugging'],
    duties: [
      { id: 'd1', text: 'Check CI and open P1 bugs every morning', cadence: 'daily', on: true },
      { id: 'd2', text: 'Run tests first when a PR asks for review', cadence: 'event', on: true },
    ],
    perms: { content: 'write', terminal: 'ask', web: 'write', browser: 'ask', github: 'write', calendar: 'read', agents: 'write' },
  },
  {
    key: 'ledger',
    name: 'Ledger',
    model: 'Sonnet 5.5',
    roleTitle: 'Finance analyst',
    about: 'Handles books and reports',
    prompt: 'You are the finance analyst. Work only on Acme’s books, keep two decimals and name the currency; hand every payment or renewal to an owner first.',
    accountabilities: ['Reconcile monthly vendor invoices', 'Prepare Q4 close and cash-flow summaries'],
    skills: ['invoice-reconciliation', 'financial-reporting'],
    duties: [{ id: 'd1', text: 'Issue last month’s income report on the 1st', cadence: 'monthly', on: true }],
    perms: { content: 'ask', terminal: 'read', web: 'read', browser: 'read', github: 'read', calendar: 'ask', agents: 'ask' },
  },
  {
    key: 'quill',
    name: 'Quill',
    model: 'Sonnet 5.5',
    roleTitle: 'Writer',
    about: 'Writes notes, blog posts and docs',
    prompt: 'You are the writer. Keep the tone calm and specific, no inflated adjectives; keep release notes under 300 words and attach the change list.',
    accountabilities: ['Draft customer announcements and release notes', 'Maintain editorial consistency across public docs'],
    skills: ['release-notes', 'technical-writing'],
    duties: [],
    perms: { content: 'write', terminal: 'read', web: 'write', browser: 'read', github: 'read', calendar: 'read', agents: 'ask' },
  },
  {
    key: 'sage',
    name: 'Sage',
    model: 'Haiku 4.5',
    roleTitle: 'Docs steward',
    about: 'Docs writer',
    prompt: 'You maintain Acme documentation and changelogs. Keep explanations concise and link directly to source files.',
    accountabilities: ['Keep internal runbooks and changelogs current', 'Verify cross-links between docs and code'],
    skills: ['changelog-curation', 'doc-sync'],
    duties: [],
    perms: { content: 'write', terminal: 'read', web: 'read', browser: 'read', github: 'read', calendar: 'read', agents: 'read' },
  },
  {
    key: 'relay',
    name: 'Relay',
    model: 'Sonnet 5.5',
    roleTitle: 'Support triage',
    about: 'Sorts customer mail',
    prompt: 'You sort inbound customer mail and route it to the right person. Do not reply to customers yet.',
    accountabilities: ['Classify inbound customer inquiries by urgency', 'Route escalations to the owning team'],
    skills: ['mail-triage'],
    duties: [{ id: 'd1', text: 'Sort and route each new customer email', cadence: 'event', on: false }],
    perms: { content: 'read', terminal: 'read', web: 'read', browser: 'read', github: 'read', calendar: 'read', agents: 'read' },
  },
  {
    key: 'pixel',
    name: 'Pixel',
    model: 'Haiku 4.5',
    roleTitle: 'Visual asset specialist',
    about: 'Curates product screenshots, icons, and visual assets',
    prompt: 'You prepare crisp product imagery, check visual contrast, and keep asset directories organized for release pages.',
    accountabilities: ['Maintain brand icon consistency', 'Audit release screenshots and preview crops'],
    skills: ['asset-optimization'],
    duties: [],
    perms: { content: 'write', terminal: 'read', web: 'read', browser: 'ask', github: 'read', calendar: 'read', agents: 'read' },
  },
  {
    key: 'echo',
    name: 'Echo',
    model: 'Haiku 4.5',
    roleTitle: 'Legacy assistant',
    about: 'Retired legacy assistant',
    prompt: 'Retired legacy assistant.',
    duties: [],
    retired: true,
  },
]

const AGENT_KEYS = new Set<string>([...COMMS_AGENTS.map(a => a.key), ...V7_AGENTS.map(a => a.key)])

const V7_ROLES: readonly { readonly name: string; readonly team: string; readonly holder?: string }[] = [
  { name: 'Engineering lead', team: 'product', holder: 'atlas' },
  { name: 'Designer', team: 'product', holder: 'ming' },
  { name: 'Release captain', team: 'product' },
  { name: 'Growth lead', team: 'growth', holder: 'sam' },
  { name: 'Researcher', team: 'growth', holder: 'scout' },
  { name: 'Writer', team: 'growth', holder: 'quill' },
  { name: 'Finance analyst', team: 'ops', holder: 'ledger' },
  { name: 'Support triage', team: 'ops' },
]

const V7_CREDENTIALS: readonly { readonly name: string; readonly provider: string; readonly ageDays: number }[] = [
  { name: 'ANTHROPIC_API_KEY', provider: 'Anthropic', ageDays: 40 },
  { name: 'GITHUB_TOKEN', provider: 'GitHub', ageDays: 12 },
  { name: 'SLACK_BOT_TOKEN', provider: 'Slack', ageDays: 90 },
]

const SEED_SUPPORT_PLUGINS = ['@moonweaveai/orsus-skill-filesystem'] as const

function canonicalSeedPluginPermissions(
  perms: Readonly<Record<string, 'read' | 'ask' | 'write'>> | undefined,
): Record<string, PluginPermission> | undefined {
  if (perms === undefined) return undefined
  const out: Record<string, PluginPermission> = {}
  const set = (id: string, level: PluginPermission): void => { out[id] = level }
  const writeOrAsk = (level: PluginPermission): PluginPermission => (level === 'read' ? 'ask' : level)
  for (const [key, level] of Object.entries(perms)) {
    if (key === 'content' || key === 'files') {
      set('@moonweaveai/orsus-tool-fs', level)
      set('@moonweaveai/orsus-tool-fs-search', 'read')
      set('@moonweaveai/orsus-experimental-workspace-domain', writeOrAsk(level))
      set('@moonweaveai/orsus-experimental-workspace-knowledge', level)
      set('@moonweaveai/orsus-tool-todo', writeOrAsk(level))
      set('@moonweaveai/orsus-tool-skill', 'read')
      set('@moonweaveai/orsus-experimental-tool-memory', level)
    } else if (key === 'terminal' || key === 'shell') {
      set('@moonweaveai/orsus-tool-bash', writeOrAsk(level))
      set('@moonweaveai/orsus-tool-pwsh', writeOrAsk(level))
    } else if (key === 'web') {
      set('@moonweaveai/orsus-tool-web', 'read')
    } else if (key === 'browser') {
      set('@moonweaveai/orsus-browser-use', level)
    } else if (key === 'github') {
      set('mcp:github', level)
    } else if (key === 'calendar') {
      set('@moonweaveai/orsus-tool-schedule', level)
    } else if (key === 'agents') {
      set('@moonweaveai/orsus-experimental-tool-agent-bus', level)
    } else {
      set(key, level)
    }
  }
  return out
}

function buildCharter(spaceId: string, owner: string, agent: AgentSeedSpec) {
  const pluginPermissions = canonicalSeedPluginPermissions(agent.perms)
  const keys = pluginPermissions === undefined ? [] : Object.keys(pluginPermissions).sort()
  const plugins = pluginPermissions === undefined
    ? []
    : [...new Set([...SEED_SUPPORT_PLUGINS, ...keys.filter(plugin => !plugin.startsWith('mcp:'))])]
  const mcpServers = keys.filter(plugin => plugin.startsWith('mcp:')).map(plugin => plugin.slice(4))
  return {
    role: { title: agent.roleTitle },
    purpose: agent.about ?? 'Work with the team.',
    domains: [],
    accountabilities: [...(agent.accountabilities ?? [])],
    duties: [],
    autonomy: {
      'read': 4, 'write-domain': 3, 'task': 3, 'message-agent': 3, 'message-human': 3,
      'external-send': 1, 'merge-deploy': 1, 'spend': 0, 'workforce': 3,
    },
    budget: {},
    scopes: [],
    escalation: [{ kind: 'human' as const, principal: owner }],
    quietHours: [],
    presetId: 'resident',
    personaPage: { spaceId, pageId: `persona-${agent.key}` },
    kpis: [],
    capabilities: {
      model: agent.model,
      systemPrompt: agent.prompt ?? '',
      skills: [...(agent.skills ?? [])],
      mcpServers,
      plugins,
      ...(pluginPermissions === undefined ? {} : { pluginPermissions }),
    },
  }
}

async function runSeedGit(cwd: string, args: readonly string[]): Promise<void> {
  await execFileAsync('git', [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Atlas',
      GIT_AUTHOR_EMAIL: 'atlas@acme.co',
      GIT_COMMITTER_NAME: 'Atlas',
      GIT_COMMITTER_EMAIL: 'atlas@acme.co',
    },
  })
}

async function seedAcmeWebGitRepo(acmeWebRoot: string): Promise<void> {
  await mkdir(join(acmeWebRoot, 'src', 'auth'), { recursive: true })
  await mkdir(join(acmeWebRoot, 'tests'), { recursive: true })

  await writeFile(join(acmeWebRoot, 'package.json'), `${JSON.stringify({
    name: '@acme/web',
    version: '2.0.0-beta.4',
    private: true,
    type: 'module',
    scripts: {
      test: 'vitest run',
      dev: 'vite --port 4173',
      build: 'vite build',
    },
  }, undefined, 2)}\n`)

  await writeFile(join(acmeWebRoot, 'README.md'), [
    '# Acme Web',
    '',
    'Customer web application and authentication client for Orsus 2.0.',
    '',
    '## Auth SLA',
    '',
    '- Handshake plus up to 3 retries must complete within 20s on 3G networks.',
    '- Run `pnpm test --filter auth` to execute auth regression coverage.',
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'src', 'auth', 'retry.ts'), [
    'export interface RetryOptions {',
    '  readonly maxRetries: number',
    '  readonly baseDelayMs: number',
    '}',
    '',
    'export const DEFAULT_RETRY: RetryOptions = {',
    '  maxRetries: 3,',
    '  baseDelayMs: 600,',
    '}',
    '',
    'export function backoffDelayMs(attempt: number, baseDelayMs = DEFAULT_RETRY.baseDelayMs): number {',
    '  return baseDelayMs * Math.pow(2, attempt)',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'src', 'auth', 'login.ts'), [
    "import { backoffDelayMs, DEFAULT_RETRY } from './retry.ts'",
    '',
    'export interface LoginCredentials {',
    '  readonly email: string',
    '  readonly password: string',
    '}',
    '',
    'export interface LoginSession {',
    '  readonly token: string',
    '  readonly expiresAt: number',
    '}',
    '',
    'const FIXED_TIMEOUT_MS = 8_000',
    '',
    'export async function login(creds: LoginCredentials): Promise<LoginSession> {',
    '  const ctrl = new AbortController()',
    '  const timer = setTimeout(() => ctrl.abort(), FIXED_TIMEOUT_MS)',
    '  try {',
    '    for (let attempt = 0; attempt <= DEFAULT_RETRY.maxRetries; attempt += 1) {',
    '      const response = await fetch(\'/api/session/login\', {',
    '        method: \'POST\',',
    '        headers: { \'content-type\': \'application/json\' },',
    '        body: JSON.stringify(creds),',
    '        signal: ctrl.signal,',
    '      })',
    '      if (response.ok) return (await response.json()) as LoginSession',
    '      if (attempt < DEFAULT_RETRY.maxRetries) {',
    '        await new Promise(resolve => setTimeout(resolve, backoffDelayMs(attempt)))',
    '      }',
    '    }',
    '    throw new Error(\'Login failed after retries\')',
    '  } finally {',
    '    clearTimeout(timer)',
    '  }',
    '}',
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'tests', 'login.spec.ts'), [
    "import { describe, expect, it } from 'vitest'",
    "import { DEFAULT_RETRY, backoffDelayMs } from '../src/auth/retry.ts'",
    '',
    "describe('auth retry schedule', () => {",
    "  it('backs off exponentially across retry attempts', () => {",
    '    expect(DEFAULT_RETRY.maxRetries).toBe(3)',
    '    expect(backoffDelayMs(0)).toBe(600)',
    '    expect(backoffDelayMs(1)).toBe(1200)',
    '  })',
    '})',
    '',
  ].join('\n'))

  await runSeedGit(acmeWebRoot, ['init'])
  await runSeedGit(acmeWebRoot, ['checkout', '-B', 'main'])
  await runSeedGit(acmeWebRoot, ['config', 'user.name', 'Atlas'])
  await runSeedGit(acmeWebRoot, ['config', 'user.email', 'atlas@acme.co'])
  await runSeedGit(acmeWebRoot, ['add', '-A'])
  await runSeedGit(acmeWebRoot, ['commit', '-m', 'chore: initial acme/web auth module'])

  // Staged modification: add budget helper and jitter cap to retry.ts.
  await writeFile(join(acmeWebRoot, 'src', 'auth', 'retry.ts'), [
    'export interface RetryOptions {',
    '  readonly maxRetries: number',
    '  readonly baseDelayMs: number',
    '  readonly maxDelayMs: number',
    '}',
    '',
    'export const DEFAULT_RETRY: RetryOptions = {',
    '  maxRetries: 3,',
    '  baseDelayMs: 600,',
    '  maxDelayMs: 3_000,',
    '}',
    '',
    'export function backoffDelayMs(attempt: number, options: RetryOptions = DEFAULT_RETRY): number {',
    '  return Math.min(options.maxDelayMs, options.baseDelayMs * Math.pow(2, attempt))',
    '}',
    '',
    'export function totalRetryBackoffMs(options: RetryOptions = DEFAULT_RETRY): number {',
    '  let total = 0',
    '  for (let i = 0; i < options.maxRetries; i += 1) total += backoffDelayMs(i, options)',
    '  return total',
    '}',
    '',
  ].join('\n'))
  await runSeedGit(acmeWebRoot, ['add', 'src/auth/retry.ts'])

  // Unstaged modification (+12 / -4 style diff): replace fixed 8s timeout with handshake + retry budget.
  await writeFile(join(acmeWebRoot, 'src', 'auth', 'login.ts'), [
    "import { backoffDelayMs, DEFAULT_RETRY, totalRetryBackoffMs } from './retry.ts'",
    "import { ATTEMPT_MS, HANDSHAKE_MS, assertBudgetWithinSla } from './timeout.ts'",
    '',
    'export interface LoginCredentials {',
    '  readonly email: string',
    '  readonly password: string',
    '}',
    '',
    'export interface LoginSession {',
    '  readonly token: string',
    '  readonly expiresAt: number',
    '}',
    '',
    'export function computeLoginBudgetMs(): number {',
    '  const attemptsBudget = (DEFAULT_RETRY.maxRetries + 1) * ATTEMPT_MS',
    '  const budget = HANDSHAKE_MS + attemptsBudget + totalRetryBackoffMs(DEFAULT_RETRY)',
    '  return assertBudgetWithinSla(budget)',
    '}',
    '',
    'export async function login(creds: LoginCredentials): Promise<LoginSession> {',
    '  const ctrl = new AbortController()',
    '  const budgetMs = computeLoginBudgetMs()',
    '  const timer = setTimeout(() => ctrl.abort(), budgetMs)',
    '  try {',
    '    for (let attempt = 0; attempt <= DEFAULT_RETRY.maxRetries; attempt += 1) {',
    '      const response = await fetch(\'/api/session/login\', {',
    '        method: \'POST\',',
    '        headers: { \'content-type\': \'application/json\' },',
    '        body: JSON.stringify(creds),',
    '        signal: ctrl.signal,',
    '      })',
    '      if (response.ok) return (await response.json()) as LoginSession',
    '      if (attempt < DEFAULT_RETRY.maxRetries) {',
    '        await new Promise(resolve => setTimeout(resolve, backoffDelayMs(attempt, DEFAULT_RETRY)))',
    '      }',
    '    }',
    '    throw new Error(\'Login failed after retries\')',
    '  } finally {',
    '    clearTimeout(timer)',
    '  }',
    '}',
    '',
  ].join('\n'))

  // Untracked file: timeout budget constants and SLA guard.
  await writeFile(join(acmeWebRoot, 'src', 'auth', 'timeout.ts'), [
    '/** TLS + cold-start handshake allowance on slow 3G connections. */',
    'export const HANDSHAKE_MS = 3_500',
    '',
    '/** Per-attempt HTTP response timeout budget. */',
    'export const ATTEMPT_MS = 3_000',
    '',
    '/** Maximum end-to-end login SLA ceiling on throttled networks. */',
    'export const LOGIN_SLA_CEILING_MS = 20_000',
    '',
    '/** Clamp a computed timeout budget to the documented login SLA ceiling. */',
    'export function assertBudgetWithinSla(budgetMs: number): number {',
    '  return Math.min(LOGIN_SLA_CEILING_MS, Math.max(HANDSHAKE_MS, budgetMs))',
    '}',
    '',
  ].join('\n'))
}

async function writeProfileManifest(home: string, profile: 'desktop' | 'web', spaceId: string, owner: string): Promise<void> {
  const dir = join(home, 'profiles', profile)
  await mkdir(join(dir, 'node_modules', '@moonweaveai'), { recursive: true })
  const manifest = {
    name: `dsh-profile-${profile}`,
    private: true,
    dependencies: { [ORG_PROFILE_PKG]: `link:${ORG_PROFILE_DIR}` },
    orsus: { profile: { bundles: ['@moonweaveai/orsus-base', '@moonweaveai/orsus-web-app', ORG_PROFILE_PKG] } },
  }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
  await writeFile(join(dir, 'cordis.yml'), '[]\n')
  await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  await writeFile(join(dir, 'cordis.patch.yml'), [
    '- id: ui-settings-account',
    '  name: "@moonweaveai/orsus-client-ui-settings-account"',
    '  config:',
    '    version: 1',
    '    step: done',
    '    purpose: development',
    '    process: detailed',
    '    completion: completed',
    '    usage: detailed',
    '    developerTools: true',
    '- id: ui-settings-general',
    '  name: "@moonweaveai/orsus-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: "2026-09-28.1"',
    '- id: ui-settings-models',
    '  name: "@moonweaveai/orsus-client-ui-settings-models"',
    '  config:',
    '    credentialOnboarding: false',
    '- id: ui-settings',
    '  name: "@moonweaveai/orsus-client-ui-settings"',
    '  config:',
    '    enabled: true',
    '- id: space-peer-auth',
    '  name: "@moonweaveai/orsus-experimental-space-peer-auth"',
    '  config:',
    '    localOwner:',
    '      waitForOrganizationPages: false',
    '      bindOrganization: false',
    `      spaceId: ${JSON.stringify(spaceId)}`,
    `      principalId: ${JSON.stringify(owner)}`,
    '- id: org',
    '  name: "@moonweaveai/orsus-experimental-org"',
    '  config:',
    `    ownerPrincipal: ${JSON.stringify(owner)}`,
    '- id: client-ui-goals-dashboards',
    '  name: "@moonweaveai/orsus-experimental-client-ui-goals-dashboards"',
    '  config:',
    `    spaceId: ${JSON.stringify(spaceId)}`,
    '',
  ].join('\n'))
  const linkPath = join(dir, 'node_modules', '@moonweaveai', 'dsh-experimental-org-system-profile')
  await symlink(ORG_PROFILE_DIR, linkPath, 'dir').catch(() => {})
}

function rewritePrincipals(input: Record<string, unknown>, principals: ReadonlyMap<string, string>): Record<string, unknown> {
  const mapKey = (value: unknown): unknown => typeof value === 'string' ? (principals.get(value) ?? value) : value
  const out: Record<string, unknown> = { ...input }
  for (const field of ['lead', 'assignee', 'who', 'owner'] as const) {
    if (field in out) out[field] = mapKey(out[field])
  }
  if (Array.isArray(out['members'])) {
    out['members'] = out['members'].map(mapKey)
  }
  return out
}

function createEventClock(startAt: number) {
  let seq = 0
  let time = startAt
  return () => {
    const cur = SessionSeq(seq)
    seq += 1
    time += 1_000
    return { seq: cur, time }
  }
}

function buildLoginTimeoutEvents(startAt: number): readonly SessionEvent[] {
  const next = createEventClock(startAt)
  const cRead = ToolCallId('call-s1-read')
  const cGrep = ToolCallId('call-s1-grep')
  const cFetch = ToolCallId('call-s1-fetch')
  const cBash1 = ToolCallId('call-s1-bash-1')
  const cEdit = ToolCallId('call-s1-edit')
  const cBash2 = ToolCallId('call-s1-bash-2')

  return [
    {
      ...next(),
      type: 'turn/start',
      data: { turn: 1 },
    },
    {
      ...next(),
      type: 'user/message',
      surfaceOp: 'append',
      data: {
        id: MessageId('msg-s1-u1'),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'The login page often times out on slow networks. Find the cause and fix it.' }],
      },
    },
    {
      ...next(),
      type: 'session/title',
      data: { title: 'Fix login timeout', messageSeqs: [], source: { kind: 'user' } },
    },
    {
      ...next(),
      type: 'step/start',
      data: { turn: 1, step: 1 },
    },
    {
      ...next(),
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: {
          id: MessageId('msg-s1-a1'),
          role: 'assistant',
          source: { kind: 'model', provider: 'anthropic', model: 'claude-opus-5' },
          content: [
            { type: 'text', text: 'I will read the timeout and retry code first, then reproduce it with throttling.' },
            { type: 'tool-call', id: cRead, name: 'read_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
            { type: 'tool-call', id: cGrep, name: 'grep', arguments: JSON.stringify({ pattern: 'timeout', path: 'auth' }) },
            { type: 'tool-call', id: cFetch, name: 'fetch_page', arguments: JSON.stringify({ url: 'internal-wiki/login-sla' }) },
            { type: 'tool-call', id: cBash1, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test --filter auth' }) },
          ],
        },
        stream: [],
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: cRead, name: 'read_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
    },
    {
      ...next(),
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        effectKind: 'read',
        message: {
          id: MessageId('msg-s1-tr-read'),
          role: 'tool',
          toolCallId: cRead,
          source: { kind: 'tool', callId: cRead },
          content: [{ type: 'text', text: 'const timer = setTimeout(() => ctrl.abort(), 8_000)' }],
        },
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: cGrep, name: 'grep', arguments: JSON.stringify({ pattern: 'timeout', path: 'auth' }) },
    },
    {
      ...next(),
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        effectKind: 'search',
        message: {
          id: MessageId('msg-s1-tr-grep'),
          role: 'tool',
          toolCallId: cGrep,
          source: { kind: 'tool', callId: cGrep },
          content: [{ type: 'text', text: '7 matches across auth/client.ts and auth/retry.ts' }],
        },
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: cFetch, name: 'fetch_page', arguments: JSON.stringify({ url: 'internal-wiki/login-sla' }) },
    },
    {
      ...next(),
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        effectKind: 'read',
        message: {
          id: MessageId('msg-s1-tr-fetch'),
          role: 'tool',
          toolCallId: cFetch,
          source: { kind: 'tool', callId: cFetch },
          content: [{ type: 'text', text: 'Login SLA: handshake + 3 retries must complete within 20s on 3G.' }],
        },
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: cBash1, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test --filter auth' }) },
    },
    {
      ...next(),
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        effectKind: 'run',
        message: {
          id: MessageId('msg-s1-tr-bash1'),
          role: 'tool',
          toolCallId: cBash1,
          source: { kind: 'tool', callId: cBash1 },
          isError: true,
          content: [{
            type: 'text',
            text: 'FAIL  auth/client.test.ts\n  ✕ login resolves within the retry budget (5003 ms)\n  Error: AbortError: The operation was aborted',
          }],
        },
        error: { name: 'CommandFailed', code: 'EXIT_1', reason: 'auth/client.test.ts failed' },
      },
    },
    {
      ...next(),
      type: 'step/end',
      data: { turn: 1, step: 1 },
    },
    {
      ...next(),
      type: 'step/start',
      data: { turn: 1, step: 2 },
    },
    {
      ...next(),
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 2,
        message: {
          id: MessageId('msg-s1-a2'),
          role: 'assistant',
          source: { kind: 'model', provider: 'anthropic', model: 'claude-opus-5' },
          content: [{
            type: 'text',
            text: 'Root cause: `login()` uses a fixed 8s timeout, but on a slow network the handshake plus 3 retries takes about 14s, so the request is always aborted before retries finish. I am changing the timeout to a budget that covers the handshake and every retry.',
          }],
        },
        stream: [],
      },
    },
    {
      ...next(),
      type: 'todo/write',
      data: {
        todos: [
          { content: 'Reproduce the login timeout on a slow network', status: 'completed' },
          { content: 'Find the root cause', status: 'completed' },
          { content: 'Change the timeout and retry policy', status: 'in_progress' },
          { content: 'Add a regression test', status: 'pending' },
          { content: 'Run the auth test suite', status: 'pending' },
        ],
      },
    },
    {
      ...next(),
      type: 'step/end',
      data: { turn: 1, step: 2 },
    },
    {
      ...next(),
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    },
    {
      ...next(),
      type: 'turn/start',
      data: { turn: 2 },
    },
    {
      ...next(),
      type: 'step/start',
      data: { turn: 2, step: 1 },
    },
    {
      ...next(),
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 2,
        step: 1,
        message: {
          id: MessageId('msg-s1-a3'),
          role: 'assistant',
          source: { kind: 'model', provider: 'anthropic', model: 'claude-opus-5' },
          content: [
            { type: 'tool-call', id: cEdit, name: 'edit_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
            { type: 'tool-call', id: cBash2, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test --filter auth --coverage' }) },
          ],
        },
        stream: [],
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 2, step: 1, callId: cEdit, name: 'edit_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
    },
    {
      ...next(),
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 2,
        step: 1,
        effectKind: 'write',
        message: {
          id: MessageId('msg-s1-tr-edit'),
          role: 'tool',
          toolCallId: cEdit,
          source: { kind: 'tool', callId: cEdit },
          content: [{
            type: 'text',
            text: '- const timer = setTimeout(() => ctrl.abort(), 8_000);\n+ const budget = HANDSHAKE_MS + RETRIES * (ATTEMPT_MS + BACKOFF_MS);\n+ const timer = setTimeout(() => ctrl.abort(), budget);',
          }],
        },
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 2, step: 1, callId: cBash2, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test --filter auth --coverage' }) },
    },
  ]
}

function buildQ4ReportEvents(startAt: number): readonly SessionEvent[] {
  const next = createEventClock(startAt)
  return [
    { ...next(), type: 'turn/start', data: { turn: 1 } },
    {
      ...next(),
      type: 'user/message',
      surfaceOp: 'append',
      data: {
        id: MessageId('msg-s2-u1'),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Tidy the Q4 report and highlight any missing November invoices.' }],
      },
    },
    {
      ...next(),
      type: 'session/title',
      data: { title: 'Tidy Q4 report', messageSeqs: [], source: { kind: 'user' } },
    },
    { ...next(), type: 'step/start', data: { turn: 1, step: 1 } },
    {
      ...next(),
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: {
          id: MessageId('msg-s2-a1'),
          role: 'assistant',
          source: { kind: 'model', provider: 'anthropic', model: 'claude-opus-5' },
          content: [{
            type: 'text',
            text: 'I consolidated the Q4 figures and flagged Vendor 1042 as missing its November invoice.',
          }],
        },
        stream: [],
      },
    },
    { ...next(), type: 'step/end', data: { turn: 1, step: 1 } },
    { ...next(), type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

async function persistDurableSession(
  ctx: Context,
  id: string,
  cwd: string,
  createdAt: number,
  events: readonly SessionEvent[],
): Promise<ReturnType<typeof SessionId>> {
  const sessionId = SessionId(id)
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id: sessionId,
    createdAt,
    cwd,
    isSeeded: false,
  }
  const handle = await ctx.sessionPersistence.create(header)
  try {
    await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
  const reader = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    const slice = await reader.read()
    ctx.sessionProjectionCache.coldSnapshot(header, SessionLogOffset(0), slice.events)
  } finally {
    await reader.close()
  }
  return sessionId
}

/**
 * Seed one isolated DSH home with unified v7 demo entities and Desktop/Web profiles.
 * @param home - isolated target home directory (must not be `~/.dsh` or `ORSUS_HOME`).
 * @param password - local throwaway password for seeded members.
 * @param ownerName - display name of the Space owner.
 * @param now - epoch milliseconds used for relative due dates and file timestamps.
 * @returns counts of seeded entities and the created Space id.
 */
export async function seedV7Demo(
  home: string,
  password: string,
  ownerName = 'Chika Komari',
  now: number = Date.now(),
): Promise<SeedV7Summary> {
  const resolved = resolve(home)
  const forbidden = new Set([
    resolve(homedir(), '.orsus'),
    resolve(homedir(), '.dsh'),
    ...process.env.ORSUS_HOME === undefined ? [] : [resolve(process.env.ORSUS_HOME)],
    ...process.env.ORSUS_HOME === undefined ? [] : [resolve(process.env.ORSUS_HOME)],
  ])
  if (forbidden.has(resolved)) throw new Error(`seed-v7-demo: refusing to seed default home ${resolved}`)
  await mkdir(join(resolved, 'storages'), { recursive: true })
  const filesRoot = join(resolved, 'demo-workspace')
  await mkdir(filesRoot, { recursive: true })
  const acmeWebRoot = join(resolved, 'acme', 'web')
  await mkdir(acmeWebRoot, { recursive: true })
  await seedAcmeWebGitRepo(acmeWebRoot)

  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageSqlite, { path: join(resolved, 'storages', 'orsus.sqlite') })
  await ctx.plugin(storageDomain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(sessionPersistenceJsonl, sessionPersistenceJsonl.Config({ root: join(resolved, 'sessions') }))
  ctx.provide('sessions', { get: () => undefined, list: () => [], assertPersistenceWrite: () => undefined } as never)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionTitleService, { fallbackMaxWords: 8, fallbackMaxBytes: 80, maxTitleBytes: 120 })
  await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 200, writeIntervalMs: 60_000 })
  ctx.provide('tools', { register: () => () => undefined, attestEffect: () => () => undefined } as never)
  ctx.provide('workingDirectory', { get: () => resolved } as never)
  ctx.provide('residentToolPolicy', { register: () => () => undefined } as never)

  const approvalRef: {
    current:
      | { readonly kind: 'human'; readonly principal: string; readonly at: Date; readonly requestId: string }
      | undefined
  } = { current: undefined }
  ctx.provide('agentManagement', {
    amendCharter: async (
      _manager: unknown,
      residentId: string,
      expectedRevision: number,
      amendment: Parameters<typeof ctx.residents.amendCharter>[1],
    ) => {
      await ctx.residents.amendCharter(ResidentId(residentId), amendment, expectedRevision, approvalRef.current)
    },
    update: async (_manager: unknown, req: {
      residentId: string
      expectedRevision: number
      model?: string
      systemPrompt?: string
      pluginPermissions?: Record<string, PluginPermission>
    }) => {
      const id = ResidentId(req.residentId)
      const current = ctx.residents.get(id)!
      const prev = current.charter.capabilities ?? { model: 'Sonnet 5.5', systemPrompt: '', skills: [], mcpServers: [], plugins: [] }
      const pluginPermissions = req.pluginPermissions ?? prev.pluginPermissions
      const plugins = pluginPermissions === undefined
        ? prev.plugins
        : [...new Set([...SEED_SUPPORT_PLUGINS, ...Object.keys(pluginPermissions).filter(plugin => !plugin.startsWith('mcp:'))])]
      const mcpServers = pluginPermissions === undefined
        ? prev.mcpServers
        : Object.keys(pluginPermissions).filter(plugin => plugin.startsWith('mcp:')).map(plugin => plugin.slice(4))
      await ctx.residents.amendCharter(id, {
        capabilities: {
          ...prev,
          ...req.model === undefined ? {} : { model: req.model },
          ...req.systemPrompt === undefined ? {} : { systemPrompt: req.systemPrompt },
          plugins,
          mcpServers,
          ...pluginPermissions === undefined ? {} : { pluginPermissions },
        },
      }, req.expectedRevision, approvalRef.current)
    },
  } as never)

  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(memberPreferences)
  await ctx.plugin(objectives)
  for (const plugin of [resident, humanInbox, agentBus, spaceChat, autonomy] as const) {
    await ctx.plugin(plugin, plugin.Config({}))
  }
  // Seeded demos persist schedules, automations, and runs in real SQLite via `automations`; `duties` is stubbed for offline seeding.
  ctx.provide('duties' as never, {
    deliver: () => Promise.resolve({ decision: 'deferred', reason: 'seeded-demo' }),
    isPaused: () => false,
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    setPaused: () => Promise.resolve(),
    list: () => [],
  } as never)
  await ctx.plugin(automations, automations.Config({}))

  const registry = ctx.spaceRegistry
  if (registry.listSpaces().length > 0) throw new Error(`seed-v7-demo: ${resolved} already holds a Space`)
  const demoWorkspace = await ctx.workspaceRegistry.create(filesRoot, 'Demo')
  const acmeWorkspace = await ctx.workspaceRegistry.create(acmeWebRoot, 'acme/web')
  const space = await registry.createSpace('Acme', demoWorkspace.id)
  await registry.attachMount(space.id, demoWorkspace.id, null, null, 'demo')

  // Humans: Chika Komari (owner), Yuki Lin (admin), Sam Chen, Ming, Mira, plus pending invite Jo Park
  const owner = (await registry.inviteMember(space.id, null, ownerName, 'owner', password)).principalId
  const principals = new Map<string, string>([['me', owner], ['chika', owner]])
  for (const member of DEMO_HUMANS) {
    const role = member.key === 'yuki' ? 'admin' : 'member'
    const invited = await registry.inviteMember(space.id, owner, member.name, role, `${password}-${member.key}`)
    principals.set(member.key, invited.principalId)
  }
  const ming = await registry.inviteMember(space.id, owner, 'Ming', 'member', `${password}-ming`)
  principals.set('ming', ming.principalId)

  await ctx.plugin(org, org.Config({ ownerPrincipal: owner }))
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  await ctx.plugin(peoplePlugin, peoplePlugin.Config({}))
  await ctx.plugin(workPlugin, workPlugin.Config({}))
  await ctx.plugin(knowledgePlugin, knowledgePlugin.Config({}))
  await ctx.plugin(commsPlugin, commsPlugin.Config({}))
  await ctx.plugin(GoalsDomain, { spaceId: space.id })

  ctx.residents.registerCharterResolver({
    hasPreset: () => true, hasSkill: () => true, hasScope: () => true, hasHuman: () => true, verifyApproval: () => 'accepted',
  })
  const approval = { kind: 'human' as const, principal: owner, at: new Date(now), requestId: 'seed-v7-demo' }
  approvalRef.current = approval
  for (const agent of V7_AGENTS) {
    const id = ResidentId(agent.key)
    await ctx.residents.provision({ id, name: agent.name, charter: buildCharter(space.id, owner, agent) } as never, approval)
    principals.set(agent.key, id)
  }

  const domain = ctx.workspaceDomain
  const human: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  const act = async (name: string, input: unknown, actor: WorkspaceActor = human) => {
    const result = await domain.act(name, input, actor)
    if (!result.ok) throw new Error(`seed-v7-demo: ${name} failed with ${result.status} ${JSON.stringify('reason' in result ? result.reason : null)}`)
    return result.value
  }
  const actorOf = (key: string): WorkspaceActor => key === 'me' || key === 'chika'
    ? human
    : AGENT_KEYS.has(key)
      ? { kind: 'agent', id: key, spaceId: space.id }
      : { kind: 'human', id: principals.get(key)!, spaceId: space.id }
  const memberRef = (key: string): MemberRef => AGENT_KEYS.has(key)
    ? { kind: 'agent', resident: ResidentId(key) }
    : { kind: 'human', principal: principals.get(key)! }

  // People: member profiles, pending invite, teams, roles, agent profiles/autonomy/access, skills, credentials
  await act('updateMember', { id: owner, patch: { title: 'Owner', email: 'chika@acme.co' } })
  await act('updateMember', { id: principals.get('yuki')!, patch: { title: 'Founder · Owner', email: 'yuki@acme.co' } })
  await act('updateMember', { id: principals.get('sam')!, patch: { email: 'sam@acme.co' } })
  await act('updateMember', { id: principals.get('ming')!, patch: { email: 'ming@acme.co' } })
  await act('updateMember', { id: principals.get('mira')!, patch: { title: 'Head of Finance', email: 'mira@acme.co' } })
  const invitedJo = await act('inviteMember', { name: 'Jo Park', email: 'jo@acme.co' }) as { id: string }
  principals.set('jo', invitedJo.id)

  const teamIds = new Map<string, string>()
  for (const team of DEMO_TEAMS) {
    const id = await act('createTeam', { name: team.name, owner: principals.get(team.owner) }) as string
    teamIds.set(team.key, id)
  }
  for (const role of V7_ROLES) {
    const holder = role.holder === undefined ? undefined : principals.get(role.holder)
    await act('createRole', { name: role.name, team: teamIds.get(role.team), ...holder === undefined ? {} : { holder } })
  }
  for (const agent of V7_AGENTS) {
    await act('updateAgent', {
      id: agent.key,
      patch: {
        ...agent.about === undefined ? {} : { about: agent.about },
        ...agent.prompt === undefined ? {} : { prompt: agent.prompt },
        ...agent.duties === undefined ? {} : { duties: agent.duties },
      },
    })
    if (agent.perms !== undefined) {
      const canonicalPerms = canonicalSeedPluginPermissions(agent.perms) ?? {}
      for (const [plugin, level] of Object.entries(canonicalPerms)) {
        await act('setAccess', { agent: agent.key, plugin, level })
      }
      if (agent.perms['agents'] !== undefined) {
        await act('setAccess', { agent: agent.key, plugin: 'agents', level: agent.perms['agents'] })
      }
    }
  }
  await act('setAutonomy', { agent: 'scout', autonomy: 'full' })
  for (const skill of DEMO_SKILLS) {
    await act('createSkill', { name: skill.name, desc: [skill.desc, skill.desc], body: skill.body, scope: skill.scope })
  }
  for (const credential of V7_CREDENTIALS) {
    await act('createCredential', {
      name: credential.name,
      provider: credential.provider,
      rotatedAt: now - credential.ageDays * DAY_MS,
    })
  }

  // Work: labels, projects, tasks, milestones, blocks, views, schedules, automations, comments, attachments
  const steps = seedSteps(Math.floor(now / DAY_MS))
  for (const step of steps) {
    const rawAssignee = step.name === 'createTask' ? step.input['assignee'] : undefined
    const actor = typeof rawAssignee === 'string' && AGENT_KEYS.has(rawAssignee)
      ? { kind: 'agent' as const, id: rawAssignee, spaceId: space.id }
      : human
    await act(step.name, rewritePrincipals(step.input, principals), actor)
  }
  await act('createView', { id: 'v-bugs', name: 'Bugs', owner, labels: ['bug'] })
  await act('createView', { id: 'v-docs-ops', name: 'Docs and ops', owner, labels: ['docs', 'ops'] })
  const sc1 = await act('createSchedule', { id: 'sc1', title: 'Scout weekly competitor digest', owner: 'scout', every: 'Mondays', project: 'onboard', paused: false }) as { id: string }
  await act('createSchedule', { id: 'sc2', title: 'Ledger monthly income report', owner: 'ledger', every: '1st of the month', project: 'finance', paused: false })
  const sc3 = await act('createSchedule', { id: 'sc3', title: 'Atlas daily CI check', owner: 'atlas', every: 'Daily 09:00', project: 'launch', paused: false }) as { id: string }
  await act('createAutomation', { id: 'au1', title: 'Relay sorts customer mail', owner: 'relay', trigger: 'New customer email', on: false })
  const au2 = await act('createAutomation', { id: 'au2', title: 'Run tests when a PR asks for review', owner: 'atlas', trigger: 'PR review requested', project: 'launch', on: true }) as { id: string }
  await act('runNow', { kind: 'schedule', id: sc1.id, durationMs: 4_200 })
  await act('runNow', { kind: 'schedule', id: sc3.id, durationMs: 1_850 })
  await act('runNow', { kind: 'automation', id: au2.id, durationMs: 6_100 })
  await act('createComment', { id: 'cm1', on: { kind: 'task', id: 'CAN-142' }, text: 'Can we reproduce this on staging?' }, actorOf('sam'))
  await act('createComment', { id: 'cm2', on: { kind: 'task', id: 'CAN-142' }, text: 'Yes, 30 minutes idle is enough.' }, actorOf('atlas'))
  await act('addAttachment', { id: 'at1', on: { kind: 'task', id: 'CAN-142' }, name: 'trace.har', size: 52_000 }, actorOf('atlas'))

  // Knowledge: files, agent writes, trash, tabs, docs, icons, meta, shares, anchored comments
  await mkdir(join(filesRoot, 'logs'), { recursive: true })
  for (const file of DEMO_FILES) {
    const filePath = join(filesRoot, file.path)
    await mkdir(join(filePath, '..'), { recursive: true })
    await writeFile(filePath, file.body)
    const at = new Date(now - file.ageDays * DAY_MS)
    await utimes(filePath, at, at)
  }
  await act('syncFiles', {})
  const fileIds = new Map<string, string>()
  const indexFiles = (parent: string | null, prefix: string): void => {
    for (const row of domain.query('file', {}, human).items) {
      if (row.parent === parent) {
        const name = row.name as string
        const path = prefix === '' ? name : `${prefix}/${name}`
        fileIds.set(path, String(row.id))
        indexFiles(String(row.id), path)
      }
    }
  }
  indexFiles(null, '')
  for (const file of DEMO_FILES) {
    if (file.by === undefined) continue
    await act('writeFile', { id: fileIds.get(file.path)!, body: file.body }, { kind: 'agent', id: file.by, spaceId: space.id })
    const at = new Date(now - file.ageDays * DAY_MS)
    await utimes(join(filesRoot, file.path), at, at)
  }
  await act('deleteFile', { id: fileIds.get('archive/q3-report.csv')! })
  for (const path of ['README.md', 'src/auth/login.ts']) {
    const id = fileIds.get(path)
    if (id !== undefined) await act('openTab', { fileId: id })
  }

  const docIds = new Map<string, string>()
  for (const doc of DEMO_DOCS) {
    const parent = doc.parent === null ? null : docIds.get(doc.parent)!
    const made = await act('createDoc', { title: doc.title, kind: doc.kind, parent }) as { id: string }
    docIds.set(doc.key, made.id)
  }
  for (const doc of DEMO_DOCS) {
    const id = docIds.get(doc.key)!
    if (doc.icon !== undefined) await act('setDocIcon', { id, icon: doc.icon })
    if (doc.body !== undefined) {
      const body = doc.body
        .replace(/\{file:([^}]+)\}/g, (_, path: string) => `dsh-file:${fileIds.get(path)!}`)
        .replace(/\{doc:([^}]+)\}/g, (_, key: string) => `page:${docIds.get(key)!}`)
        .replace(/\{owner\}/g, owner)
      await act('writeDoc', { id, text: body })
    }
    if (doc.fav === true) await registry.updatePage(id, { favorite: true })
  }
  const planId = docIds.get('plan')!
  await act('setDocMeta', { id: planId, owner, status: 'progress', project: 'v2.0', goal: 'Ship v2.0 by Dec 20' })
  await act('shareDoc', { doc: planId, who: 'scout', role: 'edit' })
  await act('shareDoc', { doc: planId, who: 'atlas', role: 'view' })
  await act('shareDoc', { doc: docIds.get('invoices')!, who: 'ledger', role: 'view' })
  await act('shareDoc', { doc: docIds.get('close')!, who: 'ledger', role: 'edit' })
  await act('shareDoc', { doc: docIds.get('postmortem')!, who: 'atlas', role: 'view' })
  await act('shareDoc', { doc: docIds.get('auth')!, who: 'atlas', role: 'view' })
  await act('shareDoc', { doc: docIds.get('tracker')!, who: 'atlas', role: 'edit' })

  const dbDate = (offsetDays: number): string => new Date(now + offsetDays * DAY_MS).toISOString().slice(0, 10)
  const trackerId = docIds.get('tracker')!
  const trackerRows: readonly {
    readonly id: string
    readonly title: string
    readonly status: 'todo' | 'progress' | 'review' | 'blocked' | 'done'
    readonly owner: string
    readonly date: string
    readonly area: string[]
    readonly risk: 'low' | 'medium' | 'high'
    readonly note: string
    readonly task?: string
    readonly hue: number
  }[] = [
    { id: 'r1', title: 'Fix login timeout on slow networks', status: 'review', owner: 'atlas', date: dbDate(2), area: ['Auth', 'Core'], risk: 'high', note: 'Replaced fixed 8s timeout with handshake + retry budget; waiting on CI sign-off.', task: 'CAN-142', hue: 220 },
    { id: 'r2', title: 'Export migration dry run', status: 'blocked', owner: 'atlas', date: dbDate(3), area: ['Data'], risk: 'high', note: 'Blocked on staging API key rotation before running full backfill.', task: 'CAN-139', hue: 25 },
    { id: 'r3', title: 'Desktop installer notarization & smoke test', status: 'progress', owner: 'ming', date: dbDate(5), area: ['Desktop'], risk: 'medium', note: 'macOS arm64 passes; verifying Windows signing pipeline.', task: 'CAN-165', hue: 265 },
    { id: 'r4', title: 'v2.0 release notes & customer announcement', status: 'progress', owner: 'quill', date: dbDate(6), area: ['Docs', 'Growth'], risk: 'low', note: 'Drafted under 300 words with change list attached.', task: 'CAN-130', hue: 155 },
    { id: 'r5', title: '90% beta pass-rate verification', status: 'done', owner: 'scout', date: dbDate(-1), area: ['QA', 'Metrics'], risk: 'low', note: 'Measured per user (96.1% crash-free), matching Goals KR 2.', task: 'CAN-145', hue: 145 },
    { id: 'r6', title: 'Status page & rollback drill', status: 'todo', owner: owner, date: dbDate(9), area: ['Ops'], risk: 'medium', note: 'Confirm rollback command against v1.9.4 snapshot before launch.', task: 'CAN-147', hue: 40 },
    { id: 'r7', title: 'Onboarding checklist walkthrough', status: 'done', owner: 'sam', date: dbDate(-3), area: ['Growth'], risk: 'low', note: 'Lifted 7-day activation by 8% in beta cohort.', task: 'CAN-153', hue: 190 },
  ]
  for (const row of trackerRows) {
    await act('createDbRow', { docId: trackerId, ...row, owner: principals.get(row.owner) ?? row.owner })
  }

  const invoicesId = docIds.get('invoices')!
  const invoiceRows: readonly {
    readonly id: string
    readonly title: string
    readonly status: 'todo' | 'progress' | 'review' | 'blocked' | 'done'
    readonly owner: string
    readonly date: string
    readonly area: string[]
    readonly risk: 'low' | 'medium' | 'high'
    readonly note: string
    readonly hue: number
  }[] = [
    { id: 'inv-1042', title: 'Vendor 1042 — Cloud telemetry seats ($1,440.00)', status: 'blocked', owner: 'ledger', date: dbDate(-1), area: ['Infrastructure', 'Missing'], risk: 'high', note: 'No November invoice received; 3 of 12 seats unused for 90 days. Escalated to owner for decision.', hue: 15 },
    { id: 'inv-1038', title: 'Anthropic API usage — Nov ($4,820.50)', status: 'done', owner: 'ledger', date: dbDate(-5), area: ['AI', 'Reconciled'], risk: 'low', note: 'Matched against usage dashboard and booked to R&D.', hue: 150 },
    { id: 'inv-1040', title: 'AWS Production & Staging ($2,315.00)', status: 'review', owner: 'mira', date: dbDate(1), area: ['Infrastructure'], risk: 'medium', note: '11% MoM increase from beta load testing; awaiting Mira sign-off.', hue: 210 },
    { id: 'inv-1041', title: 'Figma Enterprise seats ($675.00)', status: 'done', owner: 'ledger', date: dbDate(-4), area: ['Design'], risk: 'low', note: 'Paid via corporate card; receipt archived.', hue: 280 },
    { id: 'inv-1043', title: 'GitHub Enterprise & Actions ($980.00)', status: 'progress', owner: 'ledger', date: dbDate(2), area: ['Engineering'], risk: 'low', note: 'Invoice received; matching Actions minutes against CI optimization.', hue: 195 },
    { id: 'inv-1044', title: 'Stripe billing & tax advisory ($1,200.00)', status: 'todo', owner: 'mira', date: dbDate(4), area: ['Finance', 'Legal'], risk: 'medium', note: 'Pending Q4 close schedule confirmation.', hue: 45 },
  ]
  for (const row of invoiceRows) {
    await act('createDbRow', { docId: invoicesId, ...row, owner: principals.get(row.owner) ?? row.owner })
  }
  const planRevisionId = registry.getPage(planId)!.headRevisionId
  const planRevision = registry.listRevisions(planId).find(rev => rev.id === planRevisionId)!
  const quoteBlock = planRevision.blocks.find((block): block is typeof block & { text: string } => 'text' in block && typeof block.text === 'string' && block.text.includes('90%'))!
  const quoteStart = quoteBlock.text.indexOf('90%')
  const quoteAnchor = { block: quoteBlock.id, from: quoteStart, to: quoteStart + 3, quote: '90%' }
  const planComment1 = await act('createComment', {
    on: { kind: 'doc', id: planId },
    text: 'Is the 90% counted per session or per user? The number has to match the Goals page.',
    anchor: quoteAnchor,
  }, actorOf('sam')) as { id: string }
  await registry.addComment({
    pageId: planId,
    revisionId: planRevisionId,
    authorId: 'scout',
    body: 'Per user; Goals KR 2 uses the same basis. I added a column to the table below to say so.',
    parentId: planComment1.id,
    anchor: `${quoteAnchor.block}:${quoteAnchor.from}-${quoteAnchor.to}`,
    anchorUnit: 'char',
    selection: { quote: quoteAnchor.quote, ranges: [{ blockId: quoteAnchor.block, start: quoteAnchor.from, end: quoteAnchor.to }] },
  })

  // Goals: all 5 Lab goals (4 active, 1 done) linked to workspace-work projects
  const goalBase = Math.max(now, Date.now())
  const goalEnd = (days: number): string => new Date(goalBase + days * DAY_MS).toISOString().slice(0, 10)
  const seedGoal = async (spec: {
    readonly title: string
    readonly desc?: string
    readonly owner: string
    readonly by?: string
    readonly people: readonly string[]
    readonly end: string
    readonly projects: readonly string[]
    readonly krs: readonly {
      readonly name: string
      readonly start: number
      readonly current: number
      readonly target: number
      readonly unit?: string
    }[]
    readonly checkins: readonly { readonly who: string; readonly health: 'on' | 'risk' | 'off'; readonly text: string }[]
    readonly done?: boolean
  }) => {
    const creator = actorOf(spec.by ?? spec.owner)
    const created = await act('createGoal', {
      title: spec.title,
      ...spec.desc === undefined ? {} : { desc: spec.desc },
      owner: principals.get(spec.owner)!,
      people: spec.people.map(key => principals.get(key)!),
      end: spec.end,
    }, creator) as { id: string }
    for (const project of spec.projects) {
      await act('linkProject', { goal: created.id, project }, human)
    }
    for (const kr of spec.krs) {
      await act('createKeyResult', {
        goal: created.id,
        name: kr.name,
        start: kr.start,
        current: kr.current,
        target: kr.target,
        ...kr.unit === undefined || kr.unit === '' ? {} : { unit: kr.unit },
      }, human)
    }
    for (const checkin of spec.checkins) {
      await act('checkIn', { goal: created.id, health: checkin.health, text: checkin.text }, actorOf(checkin.who))
    }
    if (spec.done === true) {
      await act('updateGoal', { id: created.id, patch: { done: true } }, human)
    }
    return created.id
  }
  await seedGoal({
    title: 'Ship Orsus 2.0',
    desc: '2.0 ships stable by year end: login, export and the announcement all have to close.',
    owner: 'yuki',
    people: ['atlas', 'quill', 'sam', 'ming'],
    end: goalEnd(31),
    projects: ['launch'],
    krs: [
      { name: 'Crash-free beta sessions', start: 90, current: 96.1, target: 99.5, unit: '%' },
      { name: 'Open P1 bugs', start: 14, current: 5, target: 0 },
      { name: 'Release docs and notes published', start: 0, current: 1, target: 3 },
    ],
    checkins: [
      { who: 'atlas', health: 'on', text: 'Login-timeout root cause found, fix in review; P1 bugs down from 14 to 5.' },
      { who: 'yuki', health: 'risk', text: 'The export migration is stuck on an API key and may slip 3 days. Protect the login fix and notes; move the migration to a second batch.' },
    ],
  })
  await seedGoal({
    title: 'Lift activation to 40%',
    owner: 'sam',
    people: ['scout', 'ming', 'quill'],
    end: goalEnd(62),
    projects: ['onboard', 'kb'],
    krs: [
      { name: '7-day activation of new users', start: 31, current: 34.5, target: 40, unit: '%' },
      { name: 'Onboarding experiments shipped', start: 0, current: 1, target: 3 },
    ],
    checkins: [
      { who: 'sam', health: 'on', text: 'The first onboarding test lifted activation 8% in the test group; preparing the full rollout.' },
    ],
  })
  await seedGoal({
    title: 'Close the Q4 books',
    owner: 'yuki',
    people: ['ledger'],
    end: goalEnd(15),
    projects: ['finance'],
    krs: [
      { name: 'Accounts reconciled', start: 0, current: 9, target: 12 },
      { name: 'Uncategorised transactions', start: 120, current: 18, target: 0 },
    ],
    checkins: [
      { who: 'ledger', health: 'on', text: 'Nine accounts reconciled a day early; the last three wait for bank statements.' },
    ],
  })
  await seedGoal({
    title: 'Bring CI under 8 minutes',
    owner: 'atlas',
    by: 'atlas',
    people: ['scout'],
    end: goalEnd(20),
    projects: ['launch'],
    krs: [{ name: 'Main-branch CI duration (min)', start: 14, current: 11, target: 8 }],
    checkins: [
      { who: 'atlas', health: 'on', text: 'Caching dependencies cut the average from 14 to 11 minutes; next I split the slow tests.' },
    ],
  })
  await seedGoal({
    title: 'Settle the new pricing',
    owner: 'sam',
    people: ['scout', 'ledger'],
    end: goalEnd(7),
    projects: ['finance'],
    krs: [
      { name: 'Competitors benchmarked', start: 0, current: 8, target: 8 },
      { name: 'Pricing review approved', start: 0, current: 1, target: 1 },
    ],
    checkins: [
      { who: 'sam', health: 'on', text: 'The new pricing passed review and goes live today.' },
    ],
    done: true,
  })

  // Comms: conversations, retired agents, durable JSONL sessions, checkpoints, runs, inbox items, allowances
  for (const conv of DEMO_CONVERSATIONS) {
    const id = conv.dm !== undefined
      ? await act('createDM', { with: principals.get(conv.dm) }) as string
      : await act('createGroup', {
        name: conv.name,
        members: conv.members!.map(key => principals.get(key)),
        lead: principals.get(conv.lead!),
        outcome: conv.outcome,
      }) as string
    for (const [speaker, text] of conv.lines) await act('sendMessage', { conv: id, text }, actorOf(speaker))
    if (conv.pinned === true || conv.hidden === true) {
      await ctx.spaceChat.setPreference(id as never, { pinned: conv.pinned === true, hidden: conv.hidden === true }, { kind: 'human', principal: owner })
    }
  }
  for (const agent of V7_AGENTS) {
    if (agent.retired === true) await ctx.residents.archive(ResidentId(agent.key), approval)
  }

  const s1ProductId = await persistDurableSession(ctx, 'product-s1', acmeWorkspace.path, now - 24 * MIN_MS, buildLoginTimeoutEvents(now - 24 * MIN_MS))
  const s2ProductId = await persistDurableSession(ctx, 'product-s2', acmeWorkspace.path, now - 180 * MIN_MS, buildQ4ReportEvents(now - 180 * MIN_MS))
  await acmeWorkspace.attachSession(s1ProductId)
  await acmeWorkspace.attachSession(s2ProductId)

  const s1 = await act('createSession', { agent: 'atlas', title: 'Fix login timeout', sessionId: s1ProductId, task: 'CAN-142', project: 'launch' }) as string
  await act('createCheckpoint', { session: s1, title: 'After reproducing' })
  await act('createCheckpoint', { session: s1, title: 'Before the fix' })
  await act('createSession', { agent: 'ledger', title: 'Tidy Q4 report', sessionId: s2ProductId, project: 'finance' })
  await act('startRun', { id: 'run-b2', agent: 'atlas', task: 'CAN-142', project: 'launch', session: s1, title: 'Atlas run: login timeout' })

  const postInbox = async (kind: string, agent: string, title: string, body: string, extra: Record<string, unknown> = {}) =>
    (await ctx.humanInbox.post({ kind, to: [owner], from: memberRef(agent), title, body, ...extra } as never)).id
  const risk = (level: 'low' | 'medium' | 'high', note: string) => ({ risk: { level, sandboxMode: 'workspace-write', note } })
  const pause = () => new Promise(done => setTimeout(done, 4))

  const o2 = await postInbox('brief', 'ledger', 'Scheduled run finished', 'The monthly report was refreshed.')
  await pause()
  const o1 = await postInbox('brief', 'scout', 'Competitor research finished', 'Three competitors compared.')
  await pause()
  await postInbox('mention', 'sage', 'Sage mentioned you in Ship v2.4', 'Changelog draft is ready for your review.')
  await pause()
  await postInbox('approval', 'atlas', 'Atlas wants to add the 2.0 release to the calendar', 'Adds one calendar event.', {
    basis: { trigger: 'project:launch' },
    ...risk('high', 'Modifies the shared launch calendar.'),
  })
  await pause()
  await postInbox('approval', 'quill', 'Quill wants to write the weekly draft', 'Writes one page.', {
    toolCall: { sessionId: SessionId('product-s3'), callId: ToolCallId('call-write-quill'), toolName: 'plugin-write', arguments: '{"title":"Weekly draft"}' },
    ...risk('medium', 'Writes inside the Space.'),
  })
  await pause()
  await postInbox('alert', 'quill', 'Access to the sales sheet was denied', 'The Sheets connector needs to be authorized again.', {
    actions: [{ kind: 'reauth', provider: 'google' }],
  })
  await pause()
  await postInbox('proposal', 'atlas', 'Review: login timeout fix', '18 new tests.', {
    review: { spaceId: space.id, taskId: 'CAN-142', attemptId: 'attempt-1', sessionId: s1ProductId },
  })
  await pause()
  await postInbox('draft', 'quill', 'Release moves to Dec 3; notify customers?', 'Quill drafted a notice for the customer list.', {
    basis: { trigger: 'task:CAN-139' },
    draft: {
      to: ['customers@acme.co'],
      subject: 'Release date moved to Dec 3',
      body: 'Hello,\n\nThe v2.0 release moves to December 3 to finish the export fix.\n\nThe Acme team',
    },
  })
  await pause()
  await postInbox('question', 'ledger', 'Vendor 1042 has no invoice and needs your call', '3 of 12 seats unused for 90 days.', {
    question: {
      questions: [{
        id: 'q1',
        question: 'How should the missing invoice be handled?',
        header: 'Vendor 1042',
        options: [
          { label: 'Ask the vendor', description: 'Ledger emails the vendor for the invoice.' },
          { label: 'Book an estimate', description: 'Record last month’s amount and reconcile later.' },
          { label: 'Skip this month', description: 'Defer the entry until the invoice arrives.' },
        ],
        multiSelect: false,
      }],
    },
  })
  await pause()
  await postInbox('approval', 'atlas', 'Atlas wants to push to main', '18 tests pass; touches only the auth folder.', {
    basis: { trigger: 'task:CAN-142' },
    toolCall: { sessionId: s1ProductId, callId: ToolCallId('call-s1-bash-2'), toolName: 'bash', arguments: '{"command":"git push origin main"}' },
    ...risk('high', 'Pushes to the protected branch.'),
  })
  await pause()
  await postInbox('approval', 'scout', 'Scout wants to run the core package tests', 'Runs in the sandbox for up to 5 minutes.', {
    toolCall: { sessionId: SessionId('product-s3'), callId: ToolCallId('call-test-scout'), toolName: 'run-code', arguments: '{"command":"pnpm test --filter core"}' },
    ...risk('medium', 'Runs in the sandbox for up to 5 minutes.'),
  })
  for (const id of [o1, o2]) await ctx.humanInbox.decide(id, 'done', { kind: 'human', principal: owner })

  await act('grantAllowance', { agent: 'atlas', capability: 'git.status', label: 'Read repository status and diffs', scope: 'hour' })
  await act('grantAllowance', { agent: 'scout', capability: 'vitest.run', label: 'Run package test suites', scope: 'hour' })
  await act('grantAllowance', { agent: 'ledger', capability: 'fs.read', label: 'Read invoice and ledger files', scope: 'hour' })

  await domain.flush()
  await ctx.fiber.dispose()

  // Seed representative OrsusMem records (pipeline.v9 / memory-system.v3 / schema v21) at the exact path
  // wired by org-system-profile/cordis.patch.yml so Memory renders populated data immediately on --state=seeded.
  const memoryDbPath = join(resolved, 'memory', 'agent-memory.sqlite')
  await mkdir(join(resolved, 'memory'), { recursive: true })
  const memCtx = new Context()
  const memOwner = ResidentId('scout')
  const memScopes = resolveCanonicalMemoryScopes({
    principalId: owner,
    spaceId: space.id,
    projectId: space.id,
    residentId: memOwner,
    sessionId: s1ProductId,
  })
  let seededMemories = 0
  try {
    await memCtx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: memoryDbPath,
      legacySqlitePath: join(resolved, 'memory', 'no-legacy.sqlite'),
      localModelDir: join(resolved, 'models', 'memory'),
    })
    const memory = memCtx.get('memory')
    if (memory !== undefined) {
      await memory.remember({
        resident: memOwner,
        scope: memScopes.writeScopes.space,
        kind: 'fact',
        statement: 'Acme v2.0 ships on December 20 with embedded SQLite as the default local memory store.',
        entities: ['Acme', 'v2.0', 'Embedded SQLite'],
        entity: 'Acme',
        predicate: 'default_memory_storage',
        validFrom: new Date(now - 6 * DAY_MS),
        source: { session: s1ProductId, seq: 1 },
        trust: 'verified',
        pinned: true,
        relations: [{ sourceEntity: 'Acme', relation: 'uses', targetEntity: 'Embedded SQLite' }],
      })
      seededMemories += 1
      await memory.remember({
        resident: memOwner,
        scope: memScopes.writeScopes.project,
        kind: 'fact',
        statement: 'Launch 2.0 release date moved from December 1 to December 20 after export QA findings.',
        entities: ['Launch 2.0', 'Export QA'],
        entity: 'Launch 2.0',
        predicate: 'target_date',
        validFrom: new Date(now - 2 * DAY_MS),
        source: { session: s1ProductId, seq: 2 },
        trust: 'verified',
        relations: [{ sourceEntity: 'Launch 2.0', relation: 'depends_on', targetEntity: 'Export QA' }],
      })
      seededMemories += 1
      await memory.remember({
        resident: memOwner,
        scope: memScopes.writeScopes.space,
        kind: 'preference',
        statement: 'Release notes should stay concise, under 300 words, with direct links to changed packages.',
        entities: ['Release notes', 'Quill'],
        entity: 'Release notes',
        predicate: 'style',
        validFrom: new Date(now - 10 * DAY_MS),
        source: { session: s2ProductId, seq: 1 },
        trust: 'internal',
        relations: [{ sourceEntity: 'Quill', relation: 'authors', targetEntity: 'Release notes' }],
      })
      seededMemories += 1
      await memory.remember({
        resident: memOwner,
        scope: memScopes.writeScopes.global,
        kind: 'fact',
        statement: 'Atlas requires tests to pass locally before opening a release pull request to main.',
        entities: ['Atlas', 'Release PR'],
        entity: 'Atlas',
        predicate: 'review_policy',
        validFrom: new Date(now - 14 * DAY_MS),
        source: { session: s1ProductId, seq: 3 },
        trust: 'verified',
        relations: [{ sourceEntity: 'Atlas', relation: 'enforces', targetEntity: 'Release PR' }],
      })
      seededMemories += 1
      await memory.remember({
        resident: memOwner,
        scope: memScopes.writeScopes.project,
        kind: 'fact',
        statement: 'ParadeDB PG17 serves as the optional shared multi-user memory backend.',
        entities: ['Acme', 'ParadeDB PG17'],
        entity: 'Acme',
        predicate: 'shared_memory_backend',
        validFrom: new Date(now - 4 * DAY_MS),
        source: { session: s2ProductId, seq: 2 },
        trust: 'verified',
        relations: [{ sourceEntity: 'Acme', relation: 'supports', targetEntity: 'ParadeDB PG17' }],
      })
      seededMemories += 1
      await memory.recordEpisode({
        resident: memOwner,
        scope: memScopes.writeScopes.space,
        session: s1ProductId,
        fromSeq: 1,
        toSeq: 3,
        summary: 'Reproduced the login timeout issue, added regression coverage, and aligned the v2.0 launch plan.',
        commitments: [],
        trust: 'verified',
      })
    }
  } finally {
    await memCtx.fiber.dispose()
  }

  await writeProfileManifest(resolved, 'desktop', space.id, owner)
  await writeProfileManifest(resolved, 'web', space.id, owner)

  return {
    spaceId: space.id,
    people: principals.size,
    teams: DEMO_TEAMS.length,
    roles: V7_ROLES.length,
    workActions: steps.length,
    docs: DEMO_DOCS.length,
    files: DEMO_FILES.length,
    conversations: DEMO_CONVERSATIONS.length,
    goals: 5,
    sessions: 2,
    inboxItems: 11,
    memories: seededMemories,
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { home, password, owner } = await parseDemoSeedArgs('seed-v7-demo')
  const summary = await seedV7Demo(home, password, owner)
  process.stdout.write(`seed-v7-demo: seeded ${summary.spaceId} in ${home} (${summary.people} people, ${summary.workActions} work, ${summary.docs} docs, ${summary.files} files, ${summary.conversations} conversations, ${summary.goals} goals, ${summary.sessions} sessions, ${summary.inboxItems} inbox, ${summary.memories} memories)\n`)
}
