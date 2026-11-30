/**
 * Fill an isolated DSH home with a lab-like organization for visual review: a Space `Acme`, three members, three
 * teams, eight roles with holders, three skills, and three credential references.
 * Usage: `pnpm tsx scripts/seed-people-demo.ts --home <empty-or-scratch-dir>`.
 *
 * The script writes through the real people actions into `<home>/storages`, so a Web Host started with the same
 * `DSH_HOME` serves the rows. It refuses the default home and prints no credentials; the demo owner password is the
 * fixed test value {@link DEMO_PASSWORD}. Agents are not seeded: creating one needs the resident stack, so seed them
 * with the `createAgent` action of a running Host (see the package README of `workspace-people`).
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as storageJson from '@moonweaveai/dsh-storage-json'
import * as storageDomain from '@moonweaveai/dsh-storage-domain'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as memberPreferences from '@moonweaveai/dsh-member-preferences'
import * as org from '@moonweaveai/dsh-experimental-org'
import * as domainPlugin from '@moonweaveai/dsh-experimental-workspace-domain'
import * as people from '@moonweaveai/dsh-experimental-workspace-people'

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

/**
 * Resolve the isolated home from argv and refuse the default home.
 * @param argv - arguments after the script name.
 * @param defaultHome - the product default home that must never be seeded.
 * @returns the absolute home directory.
 */
export function homeFromArgs(argv: readonly string[], defaultHome = join(homedir(), '.dsh')): string {
  const at = argv.indexOf('--home')
  const value = at < 0 ? undefined : argv[at + 1]
  if (value === undefined || value === '') throw new Error('seed-people-demo: pass --home <isolated directory>')
  const home = resolve(value)
  if (home === resolve(defaultHome)) throw new Error('seed-people-demo: refusing to seed the default home; pass an isolated directory')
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
  ctx.provide('humanInbox', { post: () => Promise.reject(new Error('seed: no inbox')), onChange: () => () => {} } as never)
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const applied = await seed(homeFromArgs(process.argv.slice(2)))
  process.stdout.write(`seed-people-demo: applied ${applied} actions\n`)
}
