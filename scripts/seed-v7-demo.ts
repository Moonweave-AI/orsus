/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Seed one isolated DSH home with unified Design Lab v7 demo data across People, Work, Knowledge, Comms, Inbox,
 * Sessions, Customize, Settings, and Goals, plus Desktop/Web profile manifests wired to `org-system-profile`.
 *
 * Usage: `node --import tsx/esm scripts/seed-v7-demo.ts --home <empty directory> --password <owner password>`
 *
 * Refuses the default home (`~/.dsh` / `DSH_HOME`) and any home that already holds a Space.
 * @module scripts/seed-v7-demo
 */

import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as storageJson from '@moonweaveai/dsh-storage-json'
import * as storageDomain from '@moonweaveai/dsh-storage-domain'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as memberPreferences from '@moonweaveai/dsh-member-preferences'
import * as resident from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import * as humanInbox from '@moonweaveai/dsh-experimental-human-inbox'
import * as agentBus from '@moonweaveai/dsh-experimental-agent-bus'
import * as spaceChat from '@moonweaveai/dsh-experimental-space-chat'
import * as autonomy from '@moonweaveai/dsh-experimental-autonomy'
import * as org from '@moonweaveai/dsh-experimental-org'
import * as objectives from '@moonweaveai/dsh-experimental-objectives'
import * as domainPlugin from '@moonweaveai/dsh-experimental-workspace-domain'
import type { WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'
import * as peoplePlugin from '@moonweaveai/dsh-experimental-workspace-people'
import * as workPlugin from '@moonweaveai/dsh-experimental-workspace-work'
import * as knowledgePlugin from '@moonweaveai/dsh-experimental-workspace-knowledge'
import * as commsPlugin from '@moonweaveai/dsh-experimental-workspace-comms'
import { parseDemoSeedArgs } from './seed-demo-helpers.ts'
import { DEMO_CREDENTIALS, DEMO_ROLES, DEMO_SKILLS, DEMO_TEAMS } from './seed-people-demo.ts'
import { seedSteps } from './seed-work-demo.ts'
import { DEMO_DOCS, DEMO_FILES } from './seed-knowledge-demo.ts'
import { DEMO_AGENTS, DEMO_CONVERSATIONS, DEMO_HUMANS } from './seed-comms-demo.ts'

const DAY_MS = 86_400_000
const ORG_PROFILE_PKG = '@moonweaveai/dsh-experimental-org-system-profile'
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
}

function buildCharter(spaceId: string, owner: string) {
  return {
    role: { title: 'Agent' }, purpose: 'Work with the team.', domains: [], accountabilities: [], duties: [],
    autonomy: {
      'read': 4, 'write-domain': 3, 'task': 3, 'message-agent': 3, 'message-human': 3,
      'external-send': 1, 'merge-deploy': 1, 'spend': 0, 'workforce': 3,
    },
    budget: {}, scopes: [], escalation: [{ kind: 'human' as const, principal: owner }], quietHours: [],
    presetId: 'default', personaPage: { spaceId, pageId: 'persona' }, kpis: [],
  }
}

async function writeProfileManifest(home: string, profile: 'desktop' | 'web', spaceId: string, owner: string): Promise<void> {
  const dir = join(home, 'profiles', profile)
  await mkdir(join(dir, 'node_modules', '@moonweaveai'), { recursive: true })
  const manifest = {
    name: `dsh-profile-${profile}`,
    private: true,
    dependencies: { [ORG_PROFILE_PKG]: `link:${ORG_PROFILE_DIR}` },
    dsh: { profile: { bundles: ['@moonweaveai/dsh-base', '@moonweaveai/dsh-web-app', ORG_PROFILE_PKG] } },
  }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
  await writeFile(join(dir, 'cordis.yml'), '[]\n')
  await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  await writeFile(join(dir, 'cordis.patch.yml'), [
    '- id: ui-settings-account',
    '  name: "@moonweaveai/dsh-client-ui-settings-account"',
    '  config:',
    '    version: 1',
    '    step: done',
    '    purpose: development',
    '    process: detailed',
    '    completion: completed',
    '    usage: detailed',
    '    developerTools: true',
    '- id: ui-settings',
    '  name: "@moonweaveai/dsh-client-ui-settings"',
    '  config:',
    '    enabled: true',
    '- id: space-peer-auth',
    '  name: "@moonweaveai/dsh-experimental-space-peer-auth"',
    '  config:',
    '    localOwner:',
    '      waitForOrganizationPages: false',
    '      bindOrganization: false',
    `      spaceId: ${JSON.stringify(spaceId)}`,
    `      principalId: ${JSON.stringify(owner)}`,
    '- id: org',
    '  name: "@moonweaveai/dsh-experimental-org"',
    '  config:',
    `    ownerPrincipal: ${JSON.stringify(owner)}`,
    '- id: client-ui-goals-dashboards',
    '  name: "@moonweaveai/dsh-experimental-client-ui-goals-dashboards"',
    '  config:',
    `    spaceId: ${JSON.stringify(spaceId)}`,
    '',
  ].join('\n'))
  const linkPath = join(dir, 'node_modules', '@moonweaveai', 'dsh-experimental-org-system-profile')
  await symlink(ORG_PROFILE_DIR, linkPath, 'dir').catch(() => {})
}

/**
 * Seed one isolated DSH home with unified v7 demo entities and Desktop/Web profiles.
 * @param home - isolated target home directory (must not be `~/.dsh` or `DSH_HOME`).
 * @param password - local throwaway password for seeded members.
 * @param ownerName - display name of the Space owner.
 * @param now - epoch milliseconds used for relative due dates and file timestamps.
 * @returns counts of seeded entities and the created Space id.
 */
export async function seedV7Demo(
  home: string,
  password: string,
  ownerName = 'Yuki Lin',
  now: number = Date.now(),
): Promise<SeedV7Summary> {
  const resolved = resolve(home)
  const forbidden = new Set([resolve(homedir(), '.dsh'), ...process.env.DSH_HOME === undefined ? [] : [resolve(process.env.DSH_HOME)]])
  if (forbidden.has(resolved)) throw new Error(`seed-v7-demo: refusing to seed default home ${resolved}`)
  await mkdir(join(resolved, 'storages'), { recursive: true })
  const filesRoot = join(resolved, 'demo-workspace')
  await mkdir(filesRoot, { recursive: true })

  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(resolved, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json', routes: {} })
  ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
  ctx.provide('sessions', { get: () => undefined, list: () => [] } as never)
  ctx.provide('tools', { register: () => () => undefined } as never)
  ctx.provide('workingDirectory', { get: () => resolved } as never)
  ctx.provide('residentToolPolicy', { register: () => () => undefined } as never)
  ctx.provide('agentManagement', {} as never)
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(memberPreferences)
  await ctx.plugin(objectives)
  for (const plugin of [resident, humanInbox, agentBus, spaceChat, autonomy] as const) {
    await ctx.plugin(plugin, plugin.Config({}))
  }

  const registry = ctx.spaceRegistry
  if (registry.listSpaces().length > 0) throw new Error(`seed-v7-demo: ${resolved} already holds a Space`)
  const workspace = await ctx.workspaceRegistry.create(filesRoot, 'Demo')
  const space = await registry.createSpace('Acme', workspace.id)
  await registry.attachMount(space.id, workspace.id, null, null, 'demo')

  const owner = (await registry.inviteMember(space.id, null, ownerName, 'owner', password)).principalId
  const principals = new Map<string, string>([['me', owner], ['yuki', owner]])
  for (const member of DEMO_HUMANS) {
    if (member.key === 'yuki') continue
    const invited = await registry.inviteMember(space.id, owner, member.name, 'member', `${password}-${member.key}`)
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

  ctx.residents.registerCharterResolver({
    hasPreset: () => true, hasSkill: () => true, hasScope: () => true, hasHuman: () => true, verifyApproval: () => 'accepted',
  })
  const approval = { kind: 'human' as const, principal: owner, at: new Date(now), requestId: 'seed-v7-demo' }
  for (const agent of DEMO_AGENTS) {
    const id = ResidentId(agent.key)
    await ctx.residents.provision({ id, name: agent.name, charter: buildCharter(space.id, owner) } as never, approval)
    principals.set(agent.key, id)
  }

  const domain = ctx.workspaceDomain
  const human: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  const act = async (name: string, input: unknown, actor: WorkspaceActor = human) => {
    const result = await domain.act(name, input, actor)
    if (!result.ok) throw new Error(`seed-v7-demo: ${name} failed with ${result.status}`)
    return result.value
  }
  const actorOf = (key: string): WorkspaceActor => key === 'me' ? human
    : DEMO_AGENTS.some(a => a.key === key) ? { kind: 'agent', id: key, spaceId: space.id } : { kind: 'human', id: principals.get(key)!, spaceId: space.id }
  const memberRef = (key: string): MemberRef => DEMO_AGENTS.some(a => a.key === key)
    ? { kind: 'agent', resident: ResidentId(key) } : { kind: 'human', principal: principals.get(key)! }

  // People: teams, roles, skills, credentials
  const teamIds = new Map<string, string>()
  for (const team of DEMO_TEAMS) {
    const id = await act('createTeam', { name: team.name, owner: principals.get(team.owner) }) as string
    teamIds.set(team.key, id)
  }
  for (const role of DEMO_ROLES) {
    const holder = role.holder === undefined ? undefined : principals.get(role.holder)
    await act('createRole', { name: role.name, team: teamIds.get(role.team), ...holder === undefined ? {} : { holder } })
  }
  for (const skill of DEMO_SKILLS) {
    await act('createSkill', { name: skill.name, desc: [skill.desc, skill.desc], body: skill.body, scope: skill.scope })
  }
  for (const credential of DEMO_CREDENTIALS) await act('createCredential', credential)

  // Work: labels, projects, tasks, milestones, blocks
  const steps = seedSteps(Math.floor(now / DAY_MS))
  for (const step of steps) await act(step.name, step.input)

  // Knowledge: files, tabs, docs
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
    if (doc.body !== undefined) {
      const body = doc.body
        .replace(/\{file:([^}]+)\}/g, (_, path: string) => `dsh-file:${fileIds.get(path)!}`)
        .replace(/\{doc:([^}]+)\}/g, (_, key: string) => `page:${docIds.get(key)!}`)
      await act('writeDoc', { id, text: body })
    }
    if (doc.fav === true) await registry.updatePage(id, { favorite: true })
  }

  // Comms: conversations, sessions, checkpoints, inbox items, allowances
  for (const conv of DEMO_CONVERSATIONS) {
    const id = conv.dm !== undefined
      ? await act('createDM', { with: principals.get(conv.dm) }) as string
      : await act('createGroup', {
        name: conv.name, members: conv.members!.map(key => principals.get(key)),
        lead: principals.get(conv.lead!), outcome: conv.outcome,
      }) as string
    for (const [speaker, text] of conv.lines) await act('sendMessage', { conv: id, text }, actorOf(speaker))
    if (conv.pinned === true || conv.hidden === true) {
      await ctx.spaceChat.setPreference(id as never, { pinned: conv.pinned === true, hidden: conv.hidden === true }, { kind: 'human', principal: owner })
    }
  }
  for (const agent of DEMO_AGENTS) if (agent.retired === true) await ctx.residents.archive(ResidentId(agent.key), approval)

  const s1 = await act('createSession', { agent: 'atlas', title: 'Fix login timeout', sessionId: 'product-s1', task: 'CAN-142', project: 'launch' }) as string
  await act('createCheckpoint', { session: s1, title: 'After reproducing' })
  await act('createCheckpoint', { session: s1, title: 'Before the fix' })
  await act('createSession', { agent: 'ledger', title: 'Tidy Q4 report', sessionId: 'product-s2', project: 'finance' })

  const postInbox = (kind: string, agent: string, title: string, body: string, extra: Record<string, unknown> = {}) =>
    ctx.humanInbox.post({ kind, to: [owner], from: memberRef(agent), title, body, ...extra } as never)
  await postInbox('approval', 'atlas', 'Atlas wants to push to main', '18 tests pass; touches only the auth folder.', { risk: { level: 'high', sandboxMode: 'workspace-write', note: 'Pushes to the protected branch.' } })
  await postInbox('question', 'ledger', 'Vendor 1042 has no invoice and needs your call', '3 of 12 seats unused for 90 days.', {
    question: { questions: [{ id: 'q1', question: 'How should the missing invoice be handled?', header: 'Vendor 1042', options: [{ label: 'Ask the vendor' }, { label: 'Book an estimate' }], multiSelect: false }] },
  })
  await postInbox('approval', 'scout', 'Scout wants to run the core package tests', 'Runs in the sandbox for up to 5 minutes.', { risk: { level: 'medium', sandboxMode: 'workspace-write', note: 'Runs package tests.' } })
  await postInbox('mention', 'sage', 'Sage mentioned you in Ship v2.4', 'Changelog draft is ready for your review.')
  await act('grantAllowance', { agent: 'scout', capability: 'terminal-input', scope: 'hour' })

  // Goals: objectives, key results, check-ins
  const period = { startsAt: now - 30 * DAY_MS, endsAt: now + 60 * DAY_MS }
  const ownerRef = { kind: 'human' as const, principal: owner }
  const samRef = { kind: 'human' as const, principal: principals.get('sam')! }
  const g1 = objectives.ObjectiveId((await ctx.objectives.createObjective({
    title: 'Double weekly active users', owner: ownerRef, period, state: 'active', confidence: 'on-track',
    createdBy: ownerRef, description: 'Grow the product with teams that return every week.',
  })).id)
  await ctx.objectives.createKeyResult({ objectiveId: g1, title: 'Weekly active users', target: { kind: 'number', start: 1200, goal: 2400, unit: 'users' }, current: 1900 }, ownerRef)
  const g2 = objectives.ObjectiveId((await ctx.objectives.createObjective({
    title: 'Ship v7 with no P1 bugs', owner: samRef, period, state: 'active', confidence: 'at-risk', createdBy: samRef,
  })).id)
  await ctx.objectives.createKeyResult({ objectiveId: g2, title: 'Open P1 bugs', target: { kind: 'number', start: 12, goal: 0, unit: 'bugs' }, current: 5 }, samRef)
  await ctx.objectives.postCheckIn({ objectiveId: g2, text: 'Two blockers remain in sync.', confidence: 'at-risk' }, samRef)

  await domain.flush()
  await ctx.fiber.dispose()
  await writeProfileManifest(resolved, 'desktop', space.id, owner)
  await writeProfileManifest(resolved, 'web', space.id, owner)

  return {
    spaceId: space.id,
    people: principals.size,
    teams: DEMO_TEAMS.length,
    roles: DEMO_ROLES.length,
    workActions: steps.length,
    docs: DEMO_DOCS.length,
    files: DEMO_FILES.length,
    conversations: DEMO_CONVERSATIONS.length,
    goals: 2,
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { home, password, owner } = await parseDemoSeedArgs('seed-v7-demo')
  const summary = await seedV7Demo(home, password, owner)
  process.stdout.write(`seed-v7-demo: seeded ${summary.spaceId} in ${home} (${summary.people} people, ${summary.workActions} work, ${summary.docs} docs, ${summary.files} files, ${summary.conversations} conversations, ${summary.goals} goals)\n`)
}
