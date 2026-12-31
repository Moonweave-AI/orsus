/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Seed one isolated Orsus home with unified Design Lab v7 demo data across People, Work, Knowledge, Comms, Inbox,
 * Sessions, Customize, Settings, and Goals, plus Desktop/Web profile manifests wired to `org-system-profile`.
 *
 * Usage: `node --import tsx/esm scripts/seed-v7-demo.ts --home <empty directory> --password <owner password>`
 *
 * Refuses the default home (`~/.orsus` / `ORSUS_HOME`) and any home that already holds a Space.
 * @module scripts/seed-v7-demo
 */

import { execFile } from 'node:child_process'
import { mkdir, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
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
import type { AssistantStreamRecord } from '@moonweaveai/orsus-llm'
import { MessageId, ReasoningEffortId, ToolCallId } from '@moonweaveai/orsus-llm/brand'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import * as resident from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, type MemberRef, type PluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import { createHumanInboxPlugin } from '@moonweaveai/orsus-experimental-human-inbox'
import * as agentBus from '@moonweaveai/orsus-experimental-agent-bus'
import * as spaceChat from '@moonweaveai/orsus-experimental-space-chat'
import * as autonomy from '@moonweaveai/orsus-experimental-autonomy'
import * as automations from '@moonweaveai/orsus-experimental-automations'
import * as org from '@moonweaveai/orsus-experimental-org'
import * as objectives from '@moonweaveai/orsus-experimental-objectives'
import { GoalsDomain } from '@moonweaveai/orsus-experimental-client-ui-goals-dashboards'
import { createSessionSnapshots } from '@moonweaveai/orsus-experimental-client-ui-session-workbench'
import SubprocessLocal from '@moonweaveai/orsus-subprocess-local'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as peoplePlugin from '@moonweaveai/orsus-experimental-workspace-people'
import * as workPlugin from '@moonweaveai/orsus-experimental-workspace-work'
import { workDomainMigration, workDomainSpec } from '../packages/experimental/workspace-work/src/schema.ts'
import * as knowledgePlugin from '@moonweaveai/orsus-experimental-workspace-knowledge'
import * as commsPlugin from '@moonweaveai/orsus-experimental-workspace-comms'
import { localDayOf, systemClock } from '@moonweaveai/orsus-util-time'
import { seedV7Memory } from './seed-v7-memory.ts'
import { parseDemoSeedArgs } from './seed-demo-helpers.ts'
import { DEMO_SKILLS, DEMO_TEAMS } from './seed-people-demo.ts'
import { seedSteps } from './seed-work-demo.ts'
import { DEMO_DOCS, DEMO_FILES } from './seed-knowledge-demo.ts'
import { DEMO_AGENTS as COMMS_AGENTS, DEMO_CONVERSATIONS, DEMO_HUMANS } from './seed-comms-demo.ts'
import { computerUseProjection } from '@moonweaveai/orsus-experimental-client-ui-environment-view'
import { buildComputerDemoEvents, COMPUTER_DEMO_SESSIONS, pendingCallId } from './seed-computer-demo.ts'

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
  readonly perms?: Readonly<Record<string, 'read' | 'ask' | 'write'>>
  readonly retired?: boolean
  /** `false` leaves the resident without a computer of its own. */
  readonly computer?: boolean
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
    perms: { content: 'write', terminal: 'ask', web: 'write', browser: 'ask', github: 'read', calendar: 'write', agents: 'ask' },
  },
  {
    key: 'atlas',
    name: 'Atlas',
    computer: false,
    model: 'Opus 5',
    roleTitle: 'Engineering lead',
    about: 'Owns code, review and releases',
    prompt: 'You are the engineering lead. Keep changes minimal, write the failing test first, and always request approval before pushing to main. Use conventional commit messages.',
    accountabilities: ['Own authentication and core reliability', 'Review pull requests and guard release quality'],
    skills: ['git-review', 'vitest-debugging'],
    perms: { content: 'write', terminal: 'ask', web: 'write', browser: 'ask', github: 'write', calendar: 'read', agents: 'write' },
  },
  {
    key: 'ledger',
    name: 'Ledger',
    model: 'Haiku 4.5',
    roleTitle: 'Finance analyst',
    about: 'Handles books and reports',
    prompt: 'You are the finance analyst. Work only on Acme’s books, keep two decimals and name the currency; hand every payment or renewal to an owner first.',
    accountabilities: ['Reconcile monthly vendor invoices', 'Prepare Q4 close and cash-flow summaries'],
    skills: ['invoice-reconciliation', 'financial-reporting'],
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
    perms: { content: 'write', terminal: 'read', web: 'write', browser: 'read', github: 'read', calendar: 'read', agents: 'ask' },
  },
  {
    key: 'relay',
    name: 'Relay',
    computer: false,
    model: 'Haiku 4.5',
    roleTitle: 'Support triage',
    about: 'Sorts customer mail',
    prompt: 'You sort inbound customer mail and route it to the right person. Do not reply to customers yet.',
    accountabilities: ['Classify inbound customer inquiries by urgency', 'Route escalations to the owning team'],
    skills: ['mail-triage'],
    perms: { content: 'read', terminal: 'read', web: 'read', browser: 'read', github: 'read', calendar: 'read', agents: 'read' },
  },
  {
    key: 'sage',
    name: 'Sage',
    computer: false,
    model: 'Haiku 4.5',
    roleTitle: 'Docs steward',
    about: 'Docs writer',
    prompt: 'You maintain Acme documentation and changelogs. Keep explanations concise and link directly to source files.',
    accountabilities: ['Keep internal runbooks and changelogs current', 'Verify cross-links between docs and code'],
    skills: ['changelog-curation', 'doc-sync'],
    perms: { content: 'write', terminal: 'read', web: 'read', browser: 'read', github: 'read', calendar: 'read', agents: 'read' },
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
    retired: true,
    perms: { content: 'write', terminal: 'read', web: 'read', browser: 'ask', github: 'read', calendar: 'read', agents: 'read' },
  },
  {
    key: 'echo',
    name: 'Echo',
    model: 'Haiku 4.5',
    roleTitle: 'Legacy assistant',
    about: 'Retired legacy assistant',
    prompt: 'Retired legacy assistant.',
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
  { name: 'GitHub token', provider: 'github', ageDays: 40 },
  { name: 'Slack OAuth', provider: 'slack', ageDays: 12 },
  { name: 'Spare API key', provider: 'custom', ageDays: 90 },
]

const SEED_SUPPORT_PLUGINS = [
  '@moonweaveai/orsus-skill-filesystem',
  '@moonweaveai/orsus-agent-instructions',
  '@moonweaveai/orsus-time-context',
  '@moonweaveai/orsus-tool-jobs',
  '@moonweaveai/orsus-compaction-basic',
  '@moonweaveai/orsus-compaction-tool-result-pruner',
  '@moonweaveai/orsus-workflow-ptc',
] as const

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
    // Without this section provisioning gives the resident its own computer.
    ...agent.computer === false ? { environment: { mode: 'host' as const } } : {},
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
  await mkdir(join(acmeWebRoot, 'auth'), { recursive: true })
  await mkdir(join(acmeWebRoot, 'api'), { recursive: true })

  await writeFile(join(acmeWebRoot, 'api', 'request.ts'), [
    'export const post = (url: string, body: unknown, ctrl: AbortController): Promise<Response> =>',
    "  fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ctrl.signal })",
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'auth', 'client.ts'), [
    "import { post } from './http'",
    "import type { Credentials, Session } from './types'",
    '',
    "const url = '/api/session/login'",
    '',
    '/** Read the signed-in session, if there is one. */',
    'export async function current(): Promise<Session | null> {',
    "  const response = await fetch('/api/session')",
    '  return response.ok ? await response.json() as Session : null',
    '}',
    '',
    '/**',
    ' * Sign a person in.',
    ' * @param creds - email and password from the login form.',
    ' * @returns the new session.',
    ' */',
    'export async function login(creds: Credentials): Promise<Session> {',
    '  const ctrl = new AbortController();',
    '  const timer = setTimeout(() => ctrl.abort(), 8_000);',
    '  try {',
    '    return await post(url, creds, { signal: ctrl.signal });',
    '  } finally {',
    '    clearTimeout(timer);',
    '  }',
    '}',
    '',
    '/** End the session on this device. */',
    'export async function logout(): Promise<void> {',
    "  await fetch('/api/session', { method: 'DELETE' })",
    '}',
    '',
    '/** Explain a failed sign-in to the person who tried. */',
    'export function describeFailure(error: unknown): string {',
    "  return error instanceof Error ? error.message : 'Sign-in failed.'",
    '}',
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'auth', 'retry.ts'), [
    '/** Time allowed for the TLS handshake on a slow network. */',
    'export const HANDSHAKE_MS = 5_000;',
    '',
    '/** Time allowed for one login attempt. */',
    'export const ATTEMPT_MS = 2_000;',
    '',
    '/** Attempts after the first one fails. */',
    'export const RETRIES = 1;',
    '',
    '/** Run a request again when it fails. */',
    'export async function withRetry<T>(request: () => Promise<T>): Promise<T> {',
    '  for (let left = RETRIES; ; left -= 1) {',
    '    try {',
    '      return await request();',
    '    } catch (error) {',
    '      if (left === 0) throw error;',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n'))

  await runSeedGit(acmeWebRoot, ['init'])
  await runSeedGit(acmeWebRoot, ['checkout', '-B', 'main'])
  await runSeedGit(acmeWebRoot, ['config', 'user.name', 'Atlas'])
  await runSeedGit(acmeWebRoot, ['config', 'user.email', 'atlas@acme.co'])
  await runSeedGit(acmeWebRoot, ['add', '-A'])
  await runSeedGit(acmeWebRoot, ['commit', '-m', 'chore: initial acme/web auth module'])
  await runSeedGit(acmeWebRoot, ['checkout', '-b', 'fix/login-timeout'])

  // The regression test is new on this branch and already staged.
  await writeFile(join(acmeWebRoot, 'auth', 'client.test.ts'), [
    "import { describe, expect, it } from 'vitest'",
    "import { login } from './client'",
    '',
    "describe('login', () => {",
    "  it('resolves within the retry budget', async () => {",
    "    await expect(login({ email: 'chika@acme.co', password: 'test' })).resolves.toBeDefined()",
    '  })',
    '})',
    '',
  ].join('\n'))

  await runSeedGit(acmeWebRoot, ['add', 'auth/client.test.ts'])

  // Unstaged changes of the login fix: +9 -3 in client.ts and +3 -1 in retry.ts.
  await writeFile(join(acmeWebRoot, 'auth', 'client.ts'), [
    "import { post } from './http'",
    "import type { Credentials, Session } from './types'",
    '',
    "const url = '/api/session/login'",
    '',
    '/** Read the signed-in session, if there is one. */',
    'export async function current(): Promise<Session | null> {',
    "  const response = await fetch('/api/session')",
    '  return response.ok ? await response.json() as Session : null',
    '}',
    '',
    '/**',
    ' * Sign a person in.',
    ' * @param creds - email and password from the login form.',
    ' * @returns the new session.',
    ' */',
    'export async function login(creds: Credentials): Promise<Session> {',
    '  const ctrl = new AbortController();',
    '  // Budget covers the handshake plus every retry, not one attempt.',
    '  const budget = HANDSHAKE_MS + RETRIES * (ATTEMPT_MS + BACKOFF_MS);',
    '  const timer = setTimeout(() => ctrl.abort(), budget);',
    '  try {',
    '    return await withRetry(() => post(url, creds, { signal: ctrl.signal }));',
    '  } finally {',
    '    clearTimeout(timer);',
    '  }',
    '}',
    '',
    '/** End the session on this device. */',
    'export async function logout(): Promise<void> {',
    "  await fetch('/api/session', { method: 'DELETE' })",
    '}',
    '',
    '/** Explain a failed sign-in to the person who tried. */',
    'export function describeFailure(error: unknown): string {',
    "  if (error instanceof DOMException && error.name === 'AbortError') {",
    "    return 'The network is slow. Try again in a moment.'",
    '  }',
    "  const reason = error instanceof Error ? error.message : ''",
    "  return reason === '' ? 'Sign-in failed.' : reason",
    '}',
    '',
  ].join('\n'))

  await writeFile(join(acmeWebRoot, 'auth', 'retry.ts'), [
    '/** Time allowed for the TLS handshake on a slow network. */',
    'export const HANDSHAKE_MS = 5_000;',
    '',
    '/** Time allowed for one login attempt. */',
    'export const ATTEMPT_MS = 2_000;',
    '',
    '/** Attempts after the first one fails. */',
    'export const RETRIES = 3;',
    '/** Pause between two attempts. */',
    'export const BACKOFF_MS = 1_000;',
    '',
    '/** Run a request again when it fails. */',
    'export async function withRetry<T>(request: () => Promise<T>): Promise<T> {',
    '  for (let left = RETRIES; ; left -= 1) {',
    '    try {',
    '      return await request();',
    '    } catch (error) {',
    '      if (left === 0) throw error;',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n'))
}

async function writeProfileManifest(home: string, profile: 'desktop' | 'web', spaceId: string, owner: string): Promise<void> {
  const dir = join(home, 'profiles', profile)
  await mkdir(join(dir, 'node_modules', '@moonweaveai'), { recursive: true })
  const manifest = {
    name: `orsus-profile-${profile}`,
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
    '    welcomeNoticeVersion: "2026-12-27.1"',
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
  const linkPath = join(dir, 'node_modules', '@moonweaveai', 'orsus-experimental-org-system-profile')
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

/** Sequence and time source of one seeded log; each call advances the time by `elapsedMs`. */
function createEventClock(startAt: number) {
  let seq = 0
  let time = startAt
  return (elapsedMs = 0) => {
    const cur = SessionSeq(seq)
    seq += 1
    time += elapsedMs
    return { seq: cur, time }
  }
}

type EventClock = ReturnType<typeof createEventClock>

/** The recorded stream of one reasoning block that finished `durationMs` after it started at `endedAt - durationMs`. */
function reasoningStream(text: string, endedAt: number, durationMs: number): AssistantStreamRecord[] {
  const time0 = endedAt - durationMs
  const half = Math.ceil(text.length / 2)
  return [
    { type: 'chunk', time: time0, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
    { type: 'reasoning-chunks', time0, index: 0, dt: [durationMs], texts: [text.slice(0, half), text.slice(half)] },
    { type: 'chunk', time: endedAt, chunk: { type: 'block-end', index: 0, block: { type: 'reasoning', text } } },
  ]
}

function buildLoginTimeoutEvents(next: EventClock, startAt: number): readonly SessionEvent[] {
  const cRead = ToolCallId('call-s1-read')
  const cGrep = ToolCallId('call-s1-grep')
  const cFetch = ToolCallId('call-s1-fetch')
  const cBash1 = ToolCallId('call-s1-bash-1')
  const cEdit = ToolCallId('call-s1-edit')
  const cBash2 = ToolCallId('call-s1-bash-2')
  const thought = 'The timeout may be shorter than the handshake plus every retry.'
  const thoughtMs = 14_000
  const recalled = [
    'Recalled memory:',
    '- [fact] Login requests retry three times before failing.',
    '- [fact] The auth handshake budget is set in auth/client.ts.',
    '- [fact] Slow networks are reproduced with browser throttling.',
  ].join('\n')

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
      type: 'user/message',
      surfaceOp: 'append',
      data: {
        id: MessageId('msg-s1-recall'),
        role: 'user',
        source: { kind: 'memory-recall', trust: 'internal', form: 'snapshot', sections: [{ name: 'memory-recall', text: recalled }] },
        content: [{ type: 'text', text: recalled }],
      },
    },
    {
      ...next(),
      type: 'request/header',
      data: { header: { config: { provider: 'anthropic', model: 'claude-opus-5', reasoningEffort: ReasoningEffortId('medium') } }, reason: 'initial' },
    },
    {
      ...next(),
      type: 'request/context',
      data: { provider: 'anthropic', model: 'claude-opus-5', contextWindow: 400_000 },
    },
    {
      ...next(thoughtMs),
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
            { type: 'reasoning', text: thought },
            { type: 'text', text: 'I will read the timeout and retry code first, then reproduce it with throttling.' },
            { type: 'tool-call', id: cRead, name: 'read_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
            { type: 'tool-call', id: cGrep, name: 'grep', arguments: JSON.stringify({ pattern: 'timeout', path: 'auth' }) },
            { type: 'tool-call', id: cFetch, name: 'fetch_page', arguments: JSON.stringify({ url: 'internal-wiki/login-sla' }) },
            { type: 'tool-call', id: cBash1, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test --filter auth' }) },
          ],
        },
        stream: reasoningStream(thought, startAt + thoughtMs, thoughtMs),
        usage: { inputTokens: 148_000, outputTokens: 0 },
      },
    },
    {
      ...next(),
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: cRead, name: 'read_file', arguments: JSON.stringify({ path: 'auth/client.ts' }) },
    },
    {
      ...next(200),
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
      ...next(400),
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
      ...next(1_100),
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
      ...next(4_600),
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
            text: '`login()` used an 8-second timeout. The handshake and three retries take about 14 seconds on a slow network. The new timeout covers both.',
          }],
        },
        stream: [],
        usage: { inputTokens: 158_000, outputTokens: 0 },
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
      ...next(3 * MIN_MS - 20_300),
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
      ...next(800),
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

/** The events that end the only step and turn of a completed one-turn session. */
function closeFirstTurn(next: EventClock): readonly SessionEvent[] {
  return [
    { ...next(), type: 'step/end', data: { turn: 1, step: 1 } },
    { ...next(), type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

function buildQ4ReportEvents(next: EventClock): readonly SessionEvent[] {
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
        content: [{ type: 'text', text: 'Prepare the quarterly report and flag unreconciled invoices.' }],
      },
    },
    {
      ...next(),
      type: 'session/title',
      data: { title: 'Tidy Q4 report', messageSeqs: [], source: { kind: 'user' } },
    },
    { ...next(), type: 'step/start', data: { turn: 1, step: 1 } },
    { ...next(), type: 'request/context', data: { provider: 'anthropic', model: 'claude-haiku-4-5', contextWindow: 200_000 } },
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
          source: { kind: 'model', provider: 'anthropic', model: 'claude-haiku-4-5' },
          content: [{
            type: 'text',
            text: 'Vendor 1042 has a missing invoice. Wait for the receipt or mark this entry for review?',
          }],
        },
        stream: [],
        usage: { inputTokens: 58000, outputTokens: 0 },
      },
    },
    ...closeFirstTurn(next),
  ]
}

function buildDependencyReviewEvents(next: EventClock): readonly SessionEvent[] {
  return [
    { ...next(), type: 'turn/start', data: { turn: 1 } },
    {
      ...next(),
      type: 'user/message',
      surfaceOp: 'append',
      data: {
        id: MessageId('msg-s3-u1'),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Map out the module dependencies in this project.' }],
      },
    },
    {
      ...next(),
      type: 'session/title',
      data: { title: 'Review project dependencies', messageSeqs: [], source: { kind: 'user' } },
    },
    { ...next(), type: 'step/start', data: { turn: 1, step: 1 } },
    { ...next(), type: 'request/context', data: { provider: 'anthropic', model: 'claude-sonnet-5-5', contextWindow: 300_000 } },
    {
      ...next(),
      type: 'assistant/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: {
          id: MessageId('msg-s3-a1'),
          role: 'assistant',
          source: { kind: 'model', provider: 'anthropic', model: 'claude-sonnet-5-5' },
          content: [{ type: 'text', text: 'Dependencies are grouped by module. Start with login or report exports?' }],
        },
        stream: [],
        usage: { inputTokens: 52000, outputTokens: 0 },
      },
    },
    ...closeFirstTurn(next),
  ]
}

/** The model and permission preset a seeded session was last used with. */
interface SessionSettings {
  readonly model: string
  readonly preset: 'read-only' | 'workspace-write' | 'danger-full-access'
}

/** Sandbox mode and approval policy bundled by each preset of the org-system profile. */
const PRESET_KNOBS = {
  'read-only': { mode: 'read-only', policy: 'ask' },
  'workspace-write': { mode: 'workspace-write', policy: 'auto' },
  'danger-full-access': { mode: 'danger-full-access', policy: 'never' },
} as const

function settingsEvents(next: EventClock, { model, preset }: SessionSettings): readonly SessionEvent[] {
  const { mode, policy } = PRESET_KNOBS[preset]
  return [
    { ...next(), type: 'model/selection', data: { provider: 'anthropic', model, reasoningEffort: ReasoningEffortId('medium') } },
    { ...next(), type: 'permission/preset', data: { preset } },
    { ...next(), type: 'sandbox/mode', data: { mode } },
    { ...next(), type: 'approval/policy', data: { policy } },
  ]
}

async function persistDurableSession(
  ctx: Context,
  id: string,
  cwd: string,
  createdAt: number,
  settings: SessionSettings,
  buildEvents: (next: EventClock, startAt: number) => readonly SessionEvent[],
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
    const next = createEventClock(createdAt)
    await handle.append([...settingsEvents(next, settings), ...buildEvents(next, createdAt)])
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
 * Store a finished run with its result on a task that is already done. The work plugin must be disposed first, which
 * releases its storage domain.
 */
async function seedFinishedRunResult(home: string, spaceId: string): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(storageSqlite, { path: join(home, 'storages', 'orsus.sqlite') })
    await ctx.plugin(storageDomain, { backend: 'sqlite', routes: {} })
    const domain = await ctx.storageDomain.open(workDomainSpec, workDomainMigration)
    try {
      await domain.table('run').update(storageDomain.scopedKey(spaceId, 'run-expenses'), run => ({
        ...run,
        status: 'done',
        rev: run.rev + 1,
        result: {
          endedAt: run.startedAt + 252_000,
          summary: 'Categorized the October expenses and matched them to invoices. Vendor 1042 has no receipt, so that entry stays flagged.',
          files: [
            { path: 'finance/october-expenses.csv', added: 14, deleted: 14 },
            { path: 'finance/unmatched-invoices.md', added: 6, deleted: 0 },
          ],
          filesTotal: 2,
          tests: { passed: 12, failed: 0, skipped: 0, command: 'pnpm test finance' },
        },
      }))
    } finally {
      await domain.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Seed one isolated Orsus home with unified v7 demo entities and Desktop/Web profiles.
 * @param home - isolated target home directory (must not be `~/.orsus` or `ORSUS_HOME`).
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
  // Listed Sessions need the computer-use value in their cached snapshot.
  ctx.sessionProjections.register(computerUseProjection)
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
  // Goal check-ins carry the Lab's ages; `undefined` is the wall clock.
  let checkInAt: number | undefined
  await ctx.plugin(objectives.createObjectivesPlugin({
    clock: { ...systemClock, now: () => new Date(checkInAt ?? Date.now()) },
  }))
  // The waiting decisions arrived ten minutes before `now`.
  const seedStartedAt = Date.now()
  const inboxPlugin = createHumanInboxPlugin({
    clock: { ...systemClock, now: () => new Date(now - 10 * MIN_MS + Date.now() - seedStartedAt) },
  })
  await ctx.plugin(inboxPlugin, inboxPlugin.Config({}))
  // Each conversation gets its own message times; `undefined` is the wall clock.
  let chatAt: number | undefined
  const chatPlugin = spaceChat.createSpaceChatPlugin({
    clock: { ...systemClock, now: () => new Date(chatAt ?? Date.now()) },
  })
  await ctx.plugin(chatPlugin, chatPlugin.Config({}))
  for (const plugin of [resident, agentBus, autonomy] as const) {
    await ctx.plugin(plugin, plugin.Config({}))
  }
  // Seeded demos persist schedules, automations, and runs in real SQLite via `automations`; `duties` is stubbed for offline seeding.
  // A seeded message counts as already handled, so its round shows finished instead of asking a model that is not there.
  const handled = (eventId: string) => Promise.resolve({ decision: 'dropped', eventId, reason: 'duplicate', message: 'seeded demo' })
  ctx.provide('duties' as never, {
    deliver: (event: { readonly id: string }) => event.id.startsWith('chat:')
      ? handled(event.id)
      : Promise.resolve({ decision: 'deferred', reason: 'seeded-demo' }),
    deliverDirectMessage: (message: { readonly eventId: string }) => handled(message.eventId),
    isPaused: () => false,
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    setPaused: () => Promise.resolve(),
    list: () => [],
  } as never)
  await ctx.plugin(automations, {})

  const registry = ctx.spaceRegistry
  if (registry.listSpaces().length > 0) throw new Error(`seed-v7-demo: ${resolved} already holds a Space`)
  const demoWorkspace = await ctx.workspaceRegistry.create(filesRoot, 'billing')
  const acmeWorkspace = await ctx.workspaceRegistry.create(acmeWebRoot, 'web')
  const space = await registry.createSpace('Acme', demoWorkspace.id)
  await registry.attachMount(space.id, demoWorkspace.id, null, null, 'demo')
  await registry.attachMount(space.id, acmeWorkspace.id, null, demoWorkspace.id, 'demo')

  // Humans: Chika Komari (owner), Yuki Lin (admin), Sam Chen, Ming, Mira, plus pending invite Jo Park
  const owner = (await registry.inviteMember(space.id, null, ownerName, 'owner', password)).principalId
  const principals = new Map<string, string>([['me', owner], ['chika', owner]])
  // v7's appearance input is the dark mode; the token-signed window reads the `owner` profile until a member signs in.
  // The lab's Home lists what agents did lately, which the product shows for runs ended since the last visit.
  for (const member of ['owner', owner]) {
    await ctx.memberPreferences.update(member, { appearance: { mode: 'dark' }, home: { lastVisitAt: now - 86_400_000 } })
  }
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
  // The workbench's snapshot service without its HTTP routes, so seeded checkpoints capture the demo repository.
  // Seeded Sessions never ran, so no Agent binding says where their files are; a context holding only the stored
  // Session headers states that they are on this Host.
  const snapshotContext = new Context()
  await snapshotContext.plugin(SubprocessLocal)
  snapshotContext.provide('sessionPersistence', ctx.get('sessionPersistence'))
  ctx.provide('sessionSnapshots', createSessionSnapshots(snapshotContext))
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
  // v7 draws each agent's face from its name; the product derives it from the immutable id, so the demo stores it.
  const faces: Readonly<Record<string, string>> = {
    scout: 'sprout:slate', atlas: 'lightbulb:amber', ledger: 'sprout:violet', quill: 'mug:teal',
    pixel: 'sprout:lavender', relay: 'barbell:sky', sage: 'lightbulb:emerald', echo: 'watering-can:lavender',
  }
  for (const agent of V7_AGENTS) {
    await act('updateAgent', {
      id: agent.key,
      patch: {
        ...faces[agent.key] === undefined ? {} : { avatar: faces[agent.key] },
        ...agent.about === undefined ? {} : { about: agent.about },
        ...agent.prompt === undefined ? {} : { prompt: agent.prompt },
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
  await act('setDefaultAutonomy', { autonomy: 'ask' })
  await act('setAutonomy', { agent: 'scout', autonomy: 'full' })
  // The Lab lists the two Space skills, with customer mail triage under communication.
  // `SKILL.md` files are written under ORSUS_HOME, which must be this home for the Host to read them back.
  const priorOrsusHome = process.env.ORSUS_HOME
  process.env.ORSUS_HOME = resolved
  for (const skill of DEMO_SKILLS.filter(item => item.scope === 'space')) {
    await act('createSkill', {
      name: skill.name, desc: [skill.desc, skill.desc], body: skill.body, scope: skill.scope,
      ...(skill.name === 'support-triage' ? { category: 'communication' } : {}),
    })
  }
  if (priorOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = priorOrsusHome
  for (const credential of V7_CREDENTIALS) {
    await act('createCredential', {
      name: credential.name,
      provider: credential.provider,
      rotatedAt: now - credential.ageDays * DAY_MS,
    })
  }

  // Work: labels, projects, tasks, milestones, blocks, views, schedules, automations, comments, attachments
  const steps = seedSteps(localDayOf(now))
  for (const step of steps) {
    const rawAssignee = step.name === 'createTask' ? step.input['assignee'] : undefined
    const actor = typeof rawAssignee === 'string' && AGENT_KEYS.has(rawAssignee)
      ? { kind: 'agent' as const, id: rawAssignee, spaceId: space.id }
      : human
    // v7's milestone days (from the demo day) and label colors.
    const day = step.name === 'createMilestone' ? { m1: 7, m4: 13, m5: 14 }[String(step.input['id'])] : undefined
    const color = step.name === 'label.create'
      ? {
        bug: 'var(--dsw-danger-dot)', feature: 'var(--dsw-accent-dot)', docs: 'var(--dsw-info-dot)',
        ops: 'var(--dsw-warn-dot)', design: 'var(--dsw-success-dot)',
      }[String(step.input['id'])]
      : undefined
    const at = day === undefined ? {} : { at: localDayOf(now) + day }
    const input = { ...step.input, ...at, ...color === undefined ? {} : { color } }
    await act(step.name, rewritePrincipals(input, principals), actor)
  }
  await act('createView', { id: 'v-bugs', name: 'Bugs', owner, labels: ['bug'] })
  await act('createView', { id: 'v-docs-ops', name: 'Docs and ops', owner, labels: ['docs', 'ops'] })
  const sc1 = await act('createSchedule', { id: 'sc1', title: 'Scout weekly competitor digest', owner: 'scout', every: 'Mondays', project: 'onboard', paused: false, instruction: 'Summarize last week’s news and releases about competitors, ranked by impact with source links, and post it to the Research space.' }) as { id: string }
  await act('createSchedule', { id: 'sc2', title: 'Ledger monthly income report', owner: 'ledger', every: '1st of the month', project: 'finance', paused: false, instruction: 'Match today’s bank transactions against the general ledger, list unmatched items and a likely cause for each.' })
  const sc3 = await act('createSchedule', { id: 'sc3', title: 'Atlas daily CI check', owner: 'atlas', every: 'Daily 09:00', project: 'launch', paused: false, instruction: 'Check the release tracker for blockers and stale review requests; nudge owners when needed.', triggerSpec: { kind: 'schedule', weekly: { days: [0, 1, 2, 3, 4, 5, 6], minute: 540 }, utcOffsetMinutes: 0 } }) as { id: string }
  await act('createAutomation', { id: 'au1', title: 'Relay sorts customer mail', owner: 'relay', trigger: 'New customer email', on: false })
  await act('createAutomation', { id: 'au2', title: 'Run tests when a PR asks for review', owner: 'atlas', trigger: 'PR review requested', project: 'launch', on: true })
  await act('runNow', { kind: 'schedule', id: sc1.id, durationMs: 4_200 })
  await act('runNow', { kind: 'schedule', id: sc3.id, durationMs: 1_850 })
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
  // The Lab's export dump is too large to edit; a sparse file has its size without its bytes.
  const dump = join(filesRoot, 'archive', 'export-dump-2026-11.log')
  await writeFile(dump, '')
  await truncate(dump, 48 * 1024 * 1024)
  const dumpAt = new Date(now - 2 * DAY_MS)
  await utimes(dump, dumpAt, dumpAt)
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
  // Folder times follow the demo days too; writing their files moved them to now.
  for (const [folder, ageDays] of [['archive', 40], ['design', 1], ['docs', 3], ['logs', 1], ['src', 9]] as const) {
    const at = new Date(now - ageDays * DAY_MS)
    await utimes(join(filesRoot, folder), at, at)
  }
  for (const path of ['README.md', 'src/auth/login.ts']) {
    const id = fileIds.get(path)
    if (id !== undefined) await act('openTab', { fileId: id })
  }

  const docIds = new Map<string, string>()
  for (const doc of DEMO_DOCS) {
    const parent = doc.parent === null ? null : docIds.get(doc.parent)!
    // Scout wrote the first draft of the plan; its later versions follow below.
    const made = await (doc.key === 'plan' && doc.body !== undefined
      ? act('createDoc', { title: doc.title, kind: doc.kind, parent, text: doc.body.split('\n').slice(0, 6).join('\n') }, actorOf('scout'))
      : act('createDoc', { title: doc.title, kind: doc.kind, parent })) as { id: string }
    docIds.set(doc.key, made.id)
  }
  for (const doc of DEMO_DOCS) {
    const id = docIds.get(doc.key)!
    if (doc.icon !== undefined) await act('setDocIcon', { id, icon: doc.icon })
    if (doc.body !== undefined) {
      const body = doc.body
        .replace(/\{file:([^}]+)\}/g, (_, path: string) => `orsus://file/${fileIds.get(path)!}`)
        .replace(/\{doc:([^}]+)\}/g, (_, key: string) => `page:${docIds.get(key)!}`)
        .replace(/\{id:([^}]+)\}/g, (_, key: string) => docIds.get(key)!)
        .replace(/\{owner\}/g, owner)
      if (doc.key === 'plan') {
        // Earlier versions of the plan, so its history lists several authors and two named versions.
        const lines = body.split('\n')
        const beforeLast = body
          .replace(/(90%[^\n]*?) ?[(（][^)）\n]*[)）]$/mu, '$1')
          .replace(/\| 90%[^|\n]*\|/u, '| 90% |')
          .replace(/^(> .*?[.。]).*$/mu, '$1')
        const beforeMove = beforeLast.replace(/^> .*$/mu, line => line.replace('9', '7'))
        const name = async (title: string): Promise<void> => {
          await act('nameDocRevision', { id, revisionId: registry.getPage(id)!.headRevisionId, name: title })
        }
        await name('First draft')
        await act('writeDoc', { id, text: lines.slice(0, 10).join('\n') }, actorOf('yuki'))
        await act('writeDoc', { id, text: beforeMove }, actorOf('atlas'))
        await act('writeDoc', { id, text: beforeLast })
        await name('Beta freeze moved')
      }
      // The owner writes last: a page an agent changed last opens with that agent's review bar.
      await act('writeDoc', { id, text: body })
    }
    if (doc.fav === true) await registry.updatePage(id, { favorite: true })
  }
  // The lab's trash: a page, a database, a folder, and a page whose folder is trashed after it.
  const trashSeeds = [
    { title: 'Old release plan', kind: 'page', parent: 'roadmap' },
    { title: 'Q3 reconciliation', kind: 'db', parent: 'fin' },
    { title: 'Interviews', kind: 'folder', parent: 'notes' },
  ] as const
  const trashed: string[] = []
  for (const seed of trashSeeds) {
    const made = await act('createDoc', { title: seed.title, kind: seed.kind, parent: docIds.get(seed.parent)! }) as { id: string }
    trashed.push(made.id)
  }
  for (const [title, body, used] of [
    ['Weekly sync', '## Agenda\n\n## Decisions\n\n## Action items\n', 14],
    ['Launch retro', '## What went well\n\n## What did not\n\n## Next steps\n', 3],
    ['My 1:1 notes', '## Notes\n', 6],
  ] as const) {
    const made = await act('saveDocTemplate', { title, body }) as { id: string }
    for (let i = 0; i < used; i++) await act('useDocTemplate', { id: made.id })
  }
  const draft = await act('createDoc', { title: 'Customer interview draft', kind: 'page', parent: trashed[2]! }) as { id: string }
  for (const id of [draft.id, ...trashed.toReversed()]) await act('deleteDoc', { id })
  const planId = docIds.get('plan')!
  await act('setDocMeta', { id: planId, owner, agent: 'scout', status: 'progress', project: 'launch' })
  await act('shareDoc', { doc: planId, who: 'scout', role: 'edit' })
  await act('shareDoc', { doc: planId, who: principals.get('yuki')!, role: 'view' })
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
    { id: 'r1', title: 'Login timeout fix', status: 'progress', owner: 'atlas', date: dbDate(2), area: ['Auth'], risk: 'high', note: 'Token expires after idle while the UI still looks signed in.', task: 'CAN-142', hue: 282 },
    { id: 'r2', title: 'v2.0 release notes', status: 'progress', owner: 'scout', date: dbDate(3), area: ['Docs'], risk: 'low', note: 'Roll up beta feedback and the change list.', task: 'CAN-139', hue: 235 },
    { id: 'r3', title: 'Desktop installer', status: 'todo', owner: 'atlas', date: dbDate(9), area: ['Desktop'], risk: 'medium', note: 'Smoke test the signed macOS and Windows builds.', task: 'CAN-165', hue: 155 },
    { id: 'r4', title: 'Sandbox security review', status: 'blocked', owner: 'sam', date: dbDate(5), area: ['Security'], risk: 'high', note: 'Waiting on the external audit result.', task: 'CAN-130', hue: 25 },
    { id: 'r5', title: 'Billing webhooks v3', status: 'todo', owner: 'atlas', date: dbDate(8), area: ['Billing'], risk: 'medium', note: 'The old event format stays until the end of December.', task: 'CAN-145', hue: 78 },
    { id: 'r6', title: 'Inbox empty states', status: 'review', owner: 'yuki', date: dbDate(1), area: ['Design'], risk: 'low', note: 'Three empty states, each with a next action.', task: 'CAN-147', hue: 330 },
    { id: 'r7', title: 'Retire legacy export', status: 'todo', owner: 'atlas', date: dbDate(12), area: ['API'], risk: 'medium', note: 'Three active customers need notice first.', task: 'CAN-153', hue: 190 },
    { id: 'r8', title: 'Permission prompt copy', status: 'done', owner: 'sam', date: dbDate(-3), area: ['Design'], risk: 'low', note: 'Merged, reviewed in both languages.', hue: 305 },
    { id: 'r9', title: 'Staging seed data', status: 'done', owner: 'atlas', date: dbDate(-5), area: ['Ops'], risk: 'low', note: 'Reset automatically every night.', hue: 155 },
  ]
  const dbColumns = Object.entries({
    name: ['Name', 'text'], status: ['Status', 'select'], owner: ['Owner', 'person'], date: ['Target', 'date'], area: ['Area', 'multi'], risk: ['Risk', 'select'],
  }).map(([id, [name, type]]) => ({ id, name, type, show: true }))
  await act('saveDbViews', { docId: trackerId, schema: dbColumns })
  await act('saveDbViews', { docId: docIds.get('invoices')!, schema: dbColumns })
  for (const { id: rowId, ...row } of trackerRows) {
    // Atlas opened the first row and Scout started it, so its panel lists two authors.
    const first = rowId === 'r1'
    await act('createDbRow', { docId: trackerId, rowId, ...row, ...(first ? { status: 'todo' } : {}), owner: principals.get(row.owner) ?? row.owner }, first ? actorOf('atlas') : human)
    if (!first) continue
    await act('updateDbRow', { docId: trackerId, rowId, patch: { status: row.status } }, actorOf('scout'))
    const { pageId } = await act('openDbRowPage', { docId: trackerId, rowId }) as { pageId: string }
    const steps = ['Confirm the owner and target date', 'Write the acceptance criteria', 'Notify affected customers']
    await act('writeDoc', { id: pageId, text: `${row.note}\n${steps.map((step, i) => `- [${i === 0 ? 'x' : ' '}] ${step}`).join('\n')}\n` })
    await act('createComment', { on: { kind: 'doc', id: pageId }, text: 'Align on the API behavior with Atlas before locking the date.' }, actorOf('sam'))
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
  for (const { id: rowId, ...row } of invoiceRows) {
    await act('createDbRow', { docId: invoicesId, rowId, ...row, owner: principals.get(row.owner) ?? row.owner })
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
    readonly start?: string
    readonly end: string
    readonly projects: readonly string[]
    readonly krs: readonly {
      readonly name: string
      readonly start: number
      readonly current: number
      readonly target: number
      readonly unit?: string
      /** Earlier values as [days ago, value], oldest first; the last one is the current value. */
      readonly past?: readonly (readonly [number, number])[]
    }[]
    readonly checkins: readonly {
      readonly who: string
      readonly health: 'on' | 'risk' | 'off'
      readonly text: string
      readonly daysAgo?: number
    }[]
    readonly done?: boolean
  }) => {
    const creator = actorOf(spec.by ?? spec.owner)
    const created = await act('createGoal', {
      title: spec.title,
      ...spec.desc === undefined ? {} : { desc: spec.desc },
      owner: principals.get(spec.owner)!,
      people: spec.people.map(key => principals.get(key)!),
      ...spec.start === undefined ? {} : { start: spec.start },
      end: spec.end,
    }, creator) as { id: string }
    for (const project of spec.projects) {
      await act('linkProject', { goal: created.id, project }, human)
    }
    for (const [index, kr] of spec.krs.entries()) {
      // The values were recorded over the weeks, so the curves and "Moved this week" show a real course.
      checkInAt = kr.past === undefined || spec.start === undefined ? undefined : Date.parse(spec.start) + (9 * 60 + index) * MIN_MS
      const result = await act('createKeyResult', {
        goal: created.id,
        name: kr.name,
        start: kr.start,
        current: kr.past === undefined ? kr.current : kr.start,
        target: kr.target,
        ...kr.unit === undefined || kr.unit === '' ? {} : { unit: kr.unit },
      }, human) as { id: string }
      for (const [daysAgo, current] of kr.past ?? []) {
        checkInAt = goalBase - daysAgo * DAY_MS
        await act('updateKeyResult', { goal: created.id, kr: result.id, patch: { current } }, human)
      }
      checkInAt = undefined
    }
    for (const checkin of spec.checkins) {
      checkInAt = checkin.daysAgo === undefined ? undefined : goalBase - checkin.daysAgo * DAY_MS
      await act('checkIn', { goal: created.id, health: checkin.health, text: checkin.text }, actorOf(checkin.who))
      checkInAt = undefined
    }
    if (spec.done === true) {
      await act('updateGoal', { id: created.id, patch: { done: true } }, human)
    }
    return created.id
  }
  await seedGoal({
    title: 'Bring CI under 8 minutes',
    owner: 'atlas',
    by: 'atlas',
    people: ['scout'],
    start: goalEnd(-12),
    end: goalEnd(18),
    projects: ['launch'],
    krs: [{ name: 'Main-branch CI duration (min)', start: 14, current: 11, target: 8, past: [[9, 13.2], [6, 12.4], [3, 11.6], [1, 11]] }],
    checkins: [
      { who: 'atlas', health: 'on', text: 'Caching dependencies cut the average from 14 to 11 minutes; next I split the slow tests.' },
    ],
  })
  const shipGoal = await seedGoal({
    title: 'Ship Orsus 2.0',
    desc: '2.0 ships stable by year end: login, export and the announcement all have to close.',
    owner: 'yuki',
    people: ['atlas', 'quill', 'sam', 'ming'],
    start: goalEnd(-31),
    end: goalEnd(29),
    projects: ['launch'],
    krs: [
      { name: 'Crash-free beta sessions', start: 90, current: 96.1, target: 99.5, unit: '%', past: [[25, 92], [18, 93.8], [11, 95.4], [6, 96.1]] },
      { name: 'Open P1 bugs', start: 14, current: 5, target: 0, past: [[27, 12], [21, 9], [14, 7], [4, 5]] },
      { name: 'Release docs and notes published', start: 0, current: 1, target: 3, past: [[9, 1]] },
    ],
    checkins: [
      { who: 'atlas', health: 'on', text: 'Login-timeout root cause found, fix in review; P1 bugs down from 14 to 5.', daysAgo: 4 },
      { who: 'yuki', health: 'risk', text: 'The export migration is stuck on an API key and may slip 3 days. Protect the login fix and notes; move the migration to a second batch.', daysAgo: 2 },
    ],
  })
  await seedGoal({
    title: 'Lift activation to 40%',
    owner: 'sam',
    people: ['scout', 'ming', 'quill'],
    start: goalEnd(-17),
    end: goalEnd(60),
    projects: ['onboard'],
    krs: [
      { name: '7-day activation of new users', start: 31, current: 34.5, target: 40, unit: '%', past: [[13, 31.8], [9, 32.9], [5, 33.8], [2, 34.5]] },
      { name: 'Onboarding experiments shipped', start: 0, current: 1, target: 3, past: [[7, 1]] },
    ],
    checkins: [
      { who: 'sam', health: 'on', text: 'The first onboarding test lifted activation 8% in the test group; preparing the full rollout.', daysAgo: 3 },
    ],
  })
  await seedGoal({
    title: 'Close the Q4 books',
    owner: 'yuki',
    people: ['ledger'],
    start: goalEnd(-14),
    end: goalEnd(13),
    projects: ['finance'],
    krs: [
      { name: 'Accounts reconciled', start: 0, current: 9, target: 12, past: [[11, 2], [8, 4], [4, 7], [1, 9]] },
      { name: 'Uncategorised transactions', start: 120, current: 18, target: 0, past: [[10, 88], [6, 47], [2, 18]] },
    ],
    checkins: [
      { who: 'ledger', health: 'on', text: 'Nine accounts reconciled a day early; the last three wait for bank statements.' },
    ],
  })
  await seedGoal({
    title: 'Settle the new pricing',
    owner: 'sam',
    people: ['scout', 'ledger'],
    end: goalEnd(7),
    projects: [],
    krs: [
      { name: 'Competitors benchmarked', start: 0, current: 8, target: 8 },
      { name: 'Pricing review approved', start: 0, current: 1, target: 1 },
    ],
    checkins: [
      { who: 'sam', health: 'on', text: 'The new pricing passed review and goes live today.' },
    ],
    done: true,
  })

  await act('setDocMeta', { id: docIds.get('plan')!, goal: shipGoal })

  // Comms: conversations, retired agents, durable JSONL sessions, checkpoints, runs, inbox items, allowances
  // The newest line of each conversation is twenty minutes after the next one; its history is hours older.
  for (const [order, conv] of DEMO_CONVERSATIONS.entries()) {
    chatAt = now - (order + 3) * 60 * MIN_MS
    const id = conv.dm !== undefined
      ? await act('createDM', { with: principals.get(conv.dm) }) as string
      : await act('createGroup', {
        name: conv.name,
        members: conv.members!.map(key => principals.get(key)),
        lead: principals.get(conv.lead!),
        outcome: conv.outcome,
      }) as string
    // The Lab's Q4 group caps handoffs at 4; a group without a choice shows the Host default.
    if (conv.key === 'q4') await act('updateGroup', { id, maxHops: 4 })
    for (const [line, [speaker, text]] of conv.lines.entries()) {
      chatAt = line === conv.lines.length - 1
        ? now - (order + 1) * 20 * MIN_MS
        : now - (order + 3) * 60 * MIN_MS + line * MIN_MS
      await act('sendMessage', { conv: id, text }, actorOf(speaker))
    }
    // The Lab counts one unread message in each waiting direct message and three in the release group; the rest are read.
    if (conv.key !== 'atlas' && conv.key !== 'ledger' && conv.key !== 'v24') await act('markGroupRead', { id })
    const pinned = conv.pinned === true
    if (pinned || conv.hidden === true) {
      await ctx.spaceChat.setPreference(id as never, { pinned, hidden: conv.hidden === true }, { kind: 'human', principal: owner })
    }
  }
  chatAt = undefined
  for (const agent of V7_AGENTS) {
    if (agent.retired === true) await ctx.residents.archive(ResidentId(agent.key), approval)
  }

  const s1ProductId = await persistDurableSession(ctx, 'product-s1', acmeWorkspace.path, now - 29 * MIN_MS, { model: 'claude-opus-5', preset: 'read-only' }, buildLoginTimeoutEvents)
  const s2ProductId = await persistDurableSession(ctx, 'product-s2', demoWorkspace.path, now - 180 * MIN_MS, { model: 'claude-haiku-4-5', preset: 'read-only' }, buildQ4ReportEvents)
  await acmeWorkspace.attachSession(s1ProductId)
  await demoWorkspace.attachSession(s2ProductId)
  const notesRoot = join(resolved, 'acme', 'notes')
  await mkdir(notesRoot, { recursive: true })
  const s3ProductId = await persistDurableSession(ctx, 'product-s3', notesRoot, now - 540 * MIN_MS, { model: 'claude-sonnet-5-5', preset: 'danger-full-access' }, buildDependencyReviewEvents)

  const s1 = await act('createSession', { agent: 'atlas', title: 'Fix login timeout', sessionId: s1ProductId, task: 'CAN-142', project: 'launch' }) as string
  await act('createCheckpoint', { session: s1, title: 'After reproducing' }, actorOf('atlas'))
  await act('createCheckpoint', { session: s1, title: 'Before the fix' }, actorOf('atlas'))
  await act('createSession', { agent: 'ledger', title: 'Tidy Q4 report', sessionId: s2ProductId, project: 'finance' })
  await act('createSession', { agent: 'scout', title: 'Review project dependencies', sessionId: s3ProductId })
  // Computer tasks belong to no project: their working directory holds only the files of those Sessions.
  const computerFilesRoot = join(resolved, 'computer', 'Session files')
  await mkdir(computerFilesRoot, { recursive: true })
  for (const [order, demo] of COMPUTER_DEMO_SESSIONS.entries()) {
    const sessionId = await persistDurableSession(ctx, demo.id, computerFilesRoot, now - (200 + order) * MIN_MS,
      { model: 'claude-haiku-4-5', preset: 'read-only' }, next => buildComputerDemoEvents(demo, next))
    await act('createSession', { agent: 'ledger', title: demo.title, sessionId })
  }
  await act('startRun', { id: 'run-b2', agent: 'atlas', task: 'CAN-142', project: 'launch', session: s1ProductId, title: 'Atlas run: login timeout' })
  await act('startRun', { id: 'run-expenses', agent: 'ledger', task: 'CAN-163', project: 'finance', session: s2ProductId, title: 'Ledger run: October expenses' })
  // The calendar captures hold no block for this run.
  const expensesBlock = ctx.workspaceDomain.query('block', {}, human).items.find(item => item['run'] === 'run-expenses')
  if (expensesBlock !== undefined) await act('deleteBlock', { id: expensesBlock.id })

  const postInbox = async (kind: string, agent: string, title: string, body: string, extra: Record<string, unknown> = {}) =>
    (await ctx.humanInbox.post({ kind, to: [owner], from: memberRef(agent), title, body, ...extra } as never)).id
  const risk = (level: 'low' | 'medium' | 'high', note: string, tier?: 3) => ({ risk: { level, sandboxMode: 'workspace-write', note, tier } })
  const pause = () => new Promise(done => setTimeout(done, 4))

  // An approval of a suspended call stays open across the Host restart; a live call's approval would expire with it.
  const suspendApproval = async (
    agent: string, title: string, body: string,
    call: {
      sessionId: ReturnType<typeof SessionId>
      toolName: string
      arguments: string
      callId?: ReturnType<typeof ToolCallId>
      freshApproval?: boolean
    },
    extra: Record<string, unknown>,
  ) => {
    if (ctx.humanInbox.suspendToolCall === undefined) throw new Error('seed-v7-demo: the Human Inbox service cannot suspend a tool call')
    return ctx.humanInbox.suspendToolCall({
      item: { kind: 'approval', to: [owner], from: memberRef(agent), title, body, ...extra } as never,
      activationId: `seed-${agent}-${call.toolName}` as never,
      call,
    })
  }

  // Settle historical work-update briefs produced while seeding tasks/goals so Other starts at the 2 demo briefs.
  for (const item of ctx.humanInbox.list(owner, 'work-updates', { states: ['open'], limit: 200 }).items) {
    await ctx.humanInbox.decide(item.id, 'done', { kind: 'human', principal: owner })
  }
  // Ledger's computer Sessions wait on stored continuations, so each approval card survives the restart.
  // Post them ahead of the newer Inbox items so the primary Priority rows stay at the top in seed order.
  // They are snoozed: still open for their Sessions, and outside the Lab's Priority list and sidebar count.
  for (const demo of COMPUTER_DEMO_SESSIONS) {
    const held = await suspendApproval('ledger', demo.pending.consequence, demo.pending.caption, {
      sessionId: SessionId(demo.id), toolName: demo.pending.tool, arguments: JSON.stringify(demo.pending.args),
      callId: pendingCallId(demo), freshApproval: true,
    }, risk('high', demo.pending.consequence, 3))
    await ctx.humanInbox.snooze(held.id, Date.now() + 365 * 86_400_000, { kind: 'human', principal: owner })
    await pause()
  }

  await postInbox('brief', 'ledger', 'Scheduled run finished', '')
  await pause()
  await postInbox('brief', 'scout', 'Competitor research finished', '')
  await pause()
  await postInbox('approval', 'atlas', 'Atlas wants to add the 2.0 release to the calendar', '', {
    basis: { trigger: 'project:launch' },
    askedBy: { actionClass: 'external', level: 1, mode: 'ask', by: 'mode' },
  })
  await pause()
  // The Q4 Session holds the unattributed approvals, so it shows as waiting and the dependency review stays idle.
  await suspendApproval('quill', 'Quill wants to write the weekly draft', '',
    { sessionId: s2ProductId, toolName: 'plugin-write', arguments: '{"title":"Weekly draft"}' }, {})
  await pause()
  await postInbox('alert', 'quill', 'Access to the sales sheet was denied', '', {
    actions: [{ kind: 'reauth', provider: 'google' }],
  })
  await pause()
  await postInbox('proposal', 'atlas', 'Review: login timeout fix', '18 new tests.', {
    review: { spaceId: space.id, taskId: 'CAN-142', attemptId: 'attempt-1', sessionId: s1ProductId },
  })
  await pause()
  await postInbox('draft', 'quill', 'Release moves to Dec 3; notify customers?', '', {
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
  await suspendApproval('atlas', 'Atlas wants to push to main', '18 tests pass; touches only the auth folder.',
    { sessionId: s1ProductId, toolName: 'git push', arguments: '{"command":"git push origin main"}', freshApproval: true },
    { basis: { trigger: 'task:CAN-142' }, ...risk('high', '18 tests pass; touches only the auth folder.', 3),
      askedBy: { actionClass: 'git', level: 1, mode: 'ask', by: 'mode' } })
  await pause()
  await suspendApproval('scout', 'Scout wants to run the core package tests', 'Runs in the sandbox for up to 5 minutes.',
    { sessionId: s2ProductId, toolName: 'run-code', arguments: '{"command":"pnpm test --filter core"}' },
    { ...risk('medium', 'Runs in the sandbox for up to 5 minutes.'),
      askedBy: { actionClass: 'other', level: 1, mode: 'ask', by: 'mode' } })

  await act('grantAllowance', { agent: 'atlas', capability: 'git.status', label: 'Read repository status and diffs', scope: 'session', session: s1 })
  await act('grantAllowance', { agent: 'scout', capability: 'vitest.run', label: 'Run package test suites', scope: 'hour' })
  await act('grantAllowance', { agent: 'ledger', capability: 'fs.read', label: 'Read invoice and ledger files', scope: 'hour' })

  const inboxItems = ctx.humanInbox.list(owner, undefined, { states: ['open'], limit: 200 }).total
  await domain.flush()
  await ctx.fiber.dispose()
  await seedFinishedRunResult(resolved, space.id)

  // Seed OrsusMem at the exact path wired by org-system-profile/cordis.patch.yml so Memory renders populated data.
  const seededMemories = await seedV7Memory({
    home: resolved, owner, spaceId: space.id, loginSession: s1ProductId, reportSession: s2ProductId,
  })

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
    sessions: 6,
    inboxItems,
    memories: seededMemories,
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { home, password, owner } = await parseDemoSeedArgs('seed-v7-demo')
  const summary = await seedV7Demo(home, password, owner)
  process.stdout.write(`seed-v7-demo: seeded ${summary.spaceId} in ${home} (${summary.people} people, ${summary.workActions} work, ${summary.docs} docs, ${summary.files} files, ${summary.conversations} conversations, ${summary.goals} goals, ${summary.sessions} sessions, ${summary.inboxItems} inbox, ${summary.memories} memories)\n`)
}
