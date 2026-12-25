/**
 * Fill an isolated Orsus home with a lab-like organization for visual review: a Space `Acme`, three members, three
 * teams, eight roles with holders, three skills, and three credential references.
 * Usage: `pnpm tsx scripts/seed-people-demo.ts --home <empty-or-scratch-dir>`.
 *
 * The script writes through the real people actions into `<home>/storages`, so a Web Host started with the same
 * `ORSUS_HOME` serves the rows. It refuses the default home and prints no credentials; the demo owner password is the
 * fixed test value {@link DEMO_PASSWORD}. Agents need the resident stack, so {@link seedAgents} creates them through the
 * `createAgent` action of a running Host: start the Web Host on the same home, then pass its tokenized URL as
 * `--host <url>` (with or without `--home`).
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as storageJson from '@moonweaveai/orsus-storage-json'
import * as storageDomain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import * as org from '@moonweaveai/orsus-experimental-org'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import * as people from '@moonweaveai/orsus-experimental-workspace-people'

/** Fixed test password of the demo members in an isolated home. */
export const DEMO_PASSWORD = 'demo-password-only'

/** One team of the demo organization; `owner` names a demo member. */
export interface DemoTeam { readonly key: string; readonly name: string; readonly owner: string }
/** One role of the demo organization; `holder` names a demo member or is absent for a vacancy. */
export interface DemoRole { readonly name: string; readonly team: string; readonly holder?: string }

/** Members in invitation order; the first is the Space owner. */
export const DEMO_MEMBERS = [
  { key: 'yuki', name: 'Yuki Lin', role: 'owner' },
  { key: 'sam', name: 'Sam Chen', role: 'member' },
  { key: 'ming', name: 'Ming', role: 'member' },
] as const

export const DEMO_TEAMS: readonly DemoTeam[] = [
  { key: 'product', name: 'Product & Eng', owner: 'yuki' },
  { key: 'growth', name: 'Growth', owner: 'sam' },
  { key: 'ops', name: 'Operations', owner: 'yuki' },
]

export const DEMO_ROLES: readonly DemoRole[] = [
  { name: 'Engineering lead', team: 'product' },
  { name: 'Designer', team: 'product', holder: 'ming' },
  { name: 'Release captain', team: 'product' },
  { name: 'Growth lead', team: 'growth', holder: 'sam' },
  { name: 'Researcher', team: 'growth' },
  { name: 'Writer', team: 'growth' },
  { name: 'Finance analyst', team: 'ops' },
  { name: 'Support triage', team: 'ops' },
]

/** One demo agent; `role` names a demo role, `retired` archives the agent after creation. */
export interface DemoAgent {
  readonly name: string
  readonly model: string
  readonly role?: string
  readonly about: string
  readonly duties: readonly { readonly text: string; readonly cadence: string }[]
  readonly retired?: boolean
}

/** Agents of the lab seed; models are route names under the first provider the Host reports. */
export const DEMO_AGENTS: readonly DemoAgent[] = [
  { name: 'Scout', model: 'sonnet-5.5', role: 'Researcher', about: 'Checks competitors, prices and market data', duties: [
    { text: 'Summarize competitor price changes every Monday', cadence: 'weekly' }, { text: 'Brief one page when a new competitor appears', cadence: 'event' }] },
  { name: 'Atlas', model: 'opus-5', role: 'Engineering lead', about: 'Owns code, review and releases', duties: [
    { text: 'Check CI and open P1 bugs every morning', cadence: 'daily' }, { text: 'Run tests first when a PR asks for review', cadence: 'event' }] },
  { name: 'Ledger', model: 'haiku-4.5', role: 'Finance analyst', about: 'Handles books and reports', duties: [{ text: 'Reconcile the ledger every month', cadence: 'monthly' }] },
  { name: 'Quill', model: 'sonnet-5.5', role: 'Writer', about: 'Writes notes, blog posts and docs', duties: [] },
  { name: 'Relay', model: 'haiku-4.5', about: 'Sorts customer mail', duties: [{ text: 'Sort incoming customer mail', cadence: 'event' }] },
  { name: 'Pixel', model: 'haiku-4.5', about: '', duties: [], retired: true },
]

/** Members invited and not yet accepted, so the chart shows an Unassigned invitation. */
export const DEMO_INVITES = [{ email: 'qiao@acme.co', name: 'Qiao Park' }] as const

/** Profile fields of the demo owner, so the roster shows a title as the lab does. */
export const DEMO_OWNER_TITLE = 'Founder · Owner'

/** One skill of the demo organization. */
export interface DemoSkill { readonly name: string; readonly desc: string; readonly body: string; readonly scope: 'space' | 'personal' }

/** Skills the Customize page lists. */
export const DEMO_SKILLS: readonly DemoSkill[] = [
  { name: 'support-triage', desc: 'Sort and route customer mail', body: '# Support triage\n\nClassify each message as billing, bug, or question, then hand it to the matching team.', scope: 'space' },
  { name: 'release-notes', desc: 'Write release notes from the template', body: '# Release notes\n\nSummarize merged changes by area. Lead with what users notice.', scope: 'space' },
  { name: 'weekly-digest', desc: 'Summarize the week for the team', body: '# Weekly digest\n\nList shipped work, open risks, and next steps in five bullets.', scope: 'personal' },
]

/** Credential references the Settings page lists; the secrets themselves are never stored here. */
export const DEMO_CREDENTIALS: readonly { readonly name: string; readonly provider: string }[] = [
  { name: 'cred:github-pat', provider: 'GitHub' },
  { name: 'cred:linear-key', provider: 'Linear' },
  { name: 'cred:stripe-live', provider: 'Stripe' },
]

/** Fetch signature the Host calls use; tests pass a fake. */
export type HostFetch = (url: string, init?: HostInit) => Promise<HostResponse>

interface HostInit { method?: string; headers?: Record<string, string>; body?: string; redirect?: 'manual' }
interface HostResponse {
  readonly headers: { getSetCookie?: () => string[]; get: (name: string) => string | null }
  json: () => Promise<unknown>
}

interface Wire { readonly result: { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown } }

/** Authenticated caller of one running Host's Remotes over the unary HTTP endpoints. */
export class HostCaller {
  private n = 0
  /**
   * @param origin - scheme, host, and port of the Host.
   * @param cookie - the `orsus-auth-*` cookie the tokenized URL issued.
   * @param http - fetch implementation.
   */
  constructor(private readonly origin: string, private readonly cookie: string, private readonly http: HostFetch) {}

  /**
   * Sign in with the tokenized URL the Host printed and keep the session cookie.
   * @param url - `http://127.0.0.1:<port>/?token=...`.
   * @param http - fetch implementation.
   * @returns a caller acting as the Host's owner.
   */
  static async open(url: string, http: HostFetch): Promise<HostCaller> {
    const target = new URL(url)
    const response = await http(target.href, { method: 'GET', redirect: 'manual' })
    const cookie = (response.headers.getSetCookie?.() ?? []).map(line => line.split(';')[0] ?? '').find(pair => pair.startsWith('orsus-auth-'))
    if (cookie === undefined) throw new Error('seed-people-demo: the Host issued no session cookie; pass the tokenized URL it printed')
    return new HostCaller(target.origin, cookie, http)
  }

  /**
   * Call one Remote method.
   * @param method - `namespace/method`.
   * @param args - method arguments keyed by parameter name.
   * @returns the method's return value.
   */
  async call(method: string, args: Record<string, unknown>): Promise<unknown> {
    this.n += 1
    const response = await this.http(`${this.origin}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: this.origin, cookie: this.cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: `seed-${this.n}`, method, payload: { args } }),
    })
    const wire = await response.json() as Wire
    if (!wire.result.ok) throw new Error(`seed-people-demo: ${method} failed: ${JSON.stringify(wire.result.error)}`)
    return wire.result.value
  }

  /**
   * Run one workspace action as the owner.
   * @param name - action name.
   * @param input - action input.
   * @returns the action result value.
   */
  async act(name: string, input: Record<string, unknown>): Promise<unknown> {
    const result = await this.call('workspace/act', { request: { name, input } }) as { ok: boolean; status?: string; value?: unknown; reason?: { key: string } }
    if (!result.ok) throw new Error(`seed-people-demo: ${name} was refused with ${result.status}: ${result.reason?.key}`)
    return result.value
  }

  /**
   * Read the entities of one kind.
   * @param kind - kind name.
   * @returns the rows.
   */
  async query(kind: string): Promise<readonly { id: string; name: string; status?: string }[]> {
    const page = await this.call('workspace/query', { request: { kind, filter: {} } }) as { items: { id: string; name: string; status?: string }[] }
    return page.items
  }
}

/**
 * Create the demo agents, set the owner's title, archive the retired ones, and invite the pending members through a running Host.
 * @param host - caller signed in as the owner of the Host that serves the seeded home.
 * @returns the number of actions applied.
 */
export async function seedAgents(host: HostCaller): Promise<number> {
  const providers = await host.call('llm/listProviders', {}) as readonly { id: string }[]
  const provider = providers[0]?.id
  if (provider === undefined) throw new Error('seed-people-demo: the Host has no model provider to route agents to')
  const roles = new Map((await host.query('role')).map(role => [role.name, role.id]))
  const owner = (await host.query('person')).find(person => person.name === DEMO_MEMBERS[0].name)
  let applied = 0
  if (owner !== undefined) { await host.act('updateMember', { id: owner.id, patch: { title: DEMO_OWNER_TITLE } }); applied += 1 }
  for (const agent of DEMO_AGENTS) {
    let row = (await host.query('person')).find(person => person.name === agent.name)
    if (row === undefined) {
      const roleId = agent.role === undefined ? undefined : roles.get(agent.role)
      if (agent.role !== undefined && roleId === undefined) throw new Error(`seed-people-demo: no role named ${agent.role}; seed the home first`)
      await host.act('createAgent', {
        name: agent.name, model: `${provider}/${agent.model}`, ...roleId === undefined ? {} : { roleId },
        ...agent.about === '' ? {} : { about: agent.about },
        duties: agent.duties.map((duty, index) => ({ id: `d${index + 1}`, text: duty.text, cadence: duty.cadence, on: true })),
      })
      applied += 1
      row = (await host.query('person')).find(person => person.name === agent.name)
    }
    if (agent.retired === true && row?.status !== 'retired') {
      await host.act('retireAgent', { id: row?.id })
      applied += 1
    }
  }
  for (const invite of DEMO_INVITES) {
    if ((await host.query('person')).some(person => person.name === invite.name)) continue
    await host.act('inviteMember', { ...invite })
    applied += 1
  }
  return applied
}

/**
 * Resolve the isolated home from argv and refuse the default home.
 * @param argv - arguments after the script name.
 * @param defaultHome - the product default home that must never be seeded.
 * @returns the absolute home directory.
 */
export function homeFromArgs(argv: readonly string[], defaultHome = join(homedir(), '.orsus')): string {
  const at = argv.indexOf('--home')
  const value = at < 0 ? undefined : argv[at + 1]
  if (value === undefined || value === '') throw new Error('seed-people-demo: pass --home <isolated directory>')
  const home = resolve(value)
  if (home === resolve(defaultHome) || home === resolve(homedir(), '.dsh')) throw new Error('seed-people-demo: refusing to seed the default home; pass an isolated directory')
  return home
}

/**
 * Seed the home.
 * @param home - isolated home directory.
 * @returns the number of teams, roles, skills, and credentials created.
 */
export async function seed(home: string): Promise<number> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(home, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(memberPreferences)
  const registry = ctx.spaceRegistry
  const space = registry.listSpaces()[0] ?? await registry.createSpace('Acme')
  const principals = new Map<string, string>()
  let owner: string | null = null
  for (const member of DEMO_MEMBERS) {
    const invited = await registry.inviteMember(space.id, owner, member.name, member.role, DEMO_PASSWORD)
    principals.set(member.key, invited.principalId)
    owner ??= invited.principalId
  }
  if (owner === null) throw new Error('seed-people-demo: no owner member')
  ctx.provide('humanInbox', { post: () => Promise.reject(new Error('seed: no inbox')), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
  ctx.provide('residents', { get: () => undefined, list: () => [] } as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.provide('autonomyAllowances', { get: () => undefined, list: () => [] } as never)
  ctx.provide('agentManagement', {} as never)
  await ctx.plugin(org, org.Config({ ownerPrincipal: owner }))
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  await ctx.plugin(people, people.Config({}))
  const actor = { kind: 'human', id: owner, spaceId: space.id } as const
  const teams = new Map<string, string>()
  let applied = 0
  for (const team of DEMO_TEAMS) {
    const result = await ctx.workspaceDomain.act('createTeam', { name: team.name, owner: principals.get(team.owner) }, actor)
    if (!result.ok) throw new Error(`seed-people-demo: createTeam failed with ${result.status}`)
    if (typeof result.value !== 'string') throw new Error('seed-people-demo: createTeam returned no id')
    teams.set(team.key, result.value)
    applied += 1
  }
  for (const role of DEMO_ROLES) {
    const holder = role.holder === undefined ? undefined : principals.get(role.holder)
    const result = await ctx.workspaceDomain.act('createRole', { name: role.name, team: teams.get(role.team), ...holder === undefined ? {} : { holder } }, actor)
    if (!result.ok) throw new Error(`seed-people-demo: createRole failed with ${result.status}`)
    applied += 1
  }
  for (const skill of DEMO_SKILLS) {
    const result = await ctx.workspaceDomain.act('createSkill', { name: skill.name, desc: [skill.desc, skill.desc], body: skill.body, scope: skill.scope }, actor)
    if (!result.ok) throw new Error(`seed-people-demo: createSkill failed with ${result.status}`)
    applied += 1
  }
  for (const credential of DEMO_CREDENTIALS) {
    const result = await ctx.workspaceDomain.act('createCredential', credential, actor)
    if (!result.ok) throw new Error(`seed-people-demo: createCredential failed with ${result.status}`)
    applied += 1
  }
  await ctx.fiber.dispose()
  return applied
}

/**
 * Read the `--host <url>` argument.
 * @param argv - arguments after the script name.
 * @returns the tokenized Host URL, or undefined when absent.
 */
export function hostFromArgs(argv: readonly string[]): string | undefined {
  const at = argv.indexOf('--host')
  return at < 0 ? undefined : argv[at + 1]
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2)
  const host = hostFromArgs(argv)
  if (host === undefined || argv.includes('--home')) {
    const applied = await seed(homeFromArgs(argv))
    process.stdout.write(`seed-people-demo: applied ${applied} actions\n`)
  }
  if (host !== undefined) {
    const applied = await seedAgents(await HostCaller.open(host, fetch))
    process.stdout.write(`seed-people-demo: applied ${applied} agent actions\n`)
  }
}
