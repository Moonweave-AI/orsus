/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Fills an isolated DSH home with people, groups, direct messages, messages, Inbox items of every kind, work sessions,
 * checkpoints and allowances that resemble the design lab's seed, so a Web Host started on that home shows the
 * Messages, Inbox and Session pages with comparable data.
 *
 * Usage: `node --import tsx/esm scripts/seed-comms-demo.ts --home <empty directory> --password <owner password>`
 *
 * The script refuses the default home and any home that already holds a Space. Stop the Host before seeding.
 * @module scripts/seed-comms-demo
 */

import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as storageJson from '@moonweaveai/dsh-storage-json'
import * as storageDomain from '@moonweaveai/dsh-storage-domain'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as resident from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import * as humanInbox from '@moonweaveai/dsh-experimental-human-inbox'
import * as agentBus from '@moonweaveai/dsh-experimental-agent-bus'
import * as spaceChat from '@moonweaveai/dsh-experimental-space-chat'
import * as autonomy from '@moonweaveai/dsh-experimental-autonomy'
import * as domainPlugin from '@moonweaveai/dsh-experimental-workspace-domain'
import type { WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'
import * as comms from '@moonweaveai/dsh-experimental-workspace-comms'

/** One agent of the demo organization. */
export interface DemoAgent { readonly key: string; readonly name: string; readonly retired?: boolean }
/** One human member besides the owner. */
export interface DemoHuman { readonly key: string; readonly name: string }
/** One conversation; `members` names demo people and `lines` are `[speaker, text]` pairs, oldest first. */
export interface DemoConversation {
  readonly key: string
  readonly dm?: string
  readonly name?: string
  readonly members?: readonly string[]
  readonly lead?: string
  readonly outcome?: string
  readonly pinned?: boolean
  readonly hidden?: boolean
  readonly lines: readonly (readonly [string, string])[]
}

export const DEMO_AGENTS: readonly DemoAgent[] = [
  { key: 'scout', name: 'Scout' }, { key: 'atlas', name: 'Atlas' }, { key: 'ledger', name: 'Ledger' }, { key: 'quill', name: 'Quill' },
  { key: 'sage', name: 'Sage' }, { key: 'relay', name: 'Relay' }, { key: 'echo', name: 'Echo', retired: true },
]
export const DEMO_HUMANS: readonly DemoHuman[] = [{ key: 'mira', name: 'Mira' }, { key: 'yuki', name: 'Yuki Lin' }, { key: 'sam', name: 'Sam Chen' }]

/** Lab conversations, oldest line first. The speaker `me` is the owner. */
export const DEMO_CONVERSATIONS: readonly DemoConversation[] = [
  { key: 'atlas', dm: 'atlas', lines: [['me', 'How is the login timeout fix going?'], ['atlas', 'The fix is written and 18 tests pass.'], ['atlas', 'Wants to push to main, awaiting approval.']] },
  { key: 'ledger', dm: 'ledger', lines: [['ledger', 'Reconciling the November invoices now.'], ['ledger', 'Vendor 1042 has no invoice, needs your call.']] },
  { key: 'scout', dm: 'scout', pinned: true, lines: [['me', 'Compare the three competitors by pricing.'], ['scout', 'Comparing three competitors’ pricing…']] },
  { key: 'v24', name: 'Ship v2.4', members: ['atlas', 'scout', 'sage'], lead: 'atlas', pinned: true, outcome: 'Ship v2.4 by Thursday with its changelog', lines: [['me', 'Let’s start.'], ['atlas', 'Release branch is cut and CI is green.'], ['scout', 'Smoke tests on staging passed.'], ['sage', 'Changelog draft is ready.']] },
  { key: 'q4', name: 'Q4 report sprint', members: ['scout', 'ledger', 'atlas'], lead: 'scout', outcome: 'Deliver the Q4 reconciliation report to Finance by Friday', lines: [['me', 'Let’s start.'], ['ledger', 'Pulled all invoices into the sheet.'], ['atlas', 'Investigating the invoice export gap.']] },
  { key: 'interviews', name: 'Customer interviews', members: ['scout', 'sage'], lead: 'sage', outcome: 'Turn 8 customer interviews into a one-page insight brief', lines: [['sage', 'Five interviews are summarized.'], ['me', 'Add the key points from session 3.']] },
  { key: 'sage', dm: 'sage', lines: [['me', 'Please fix the install steps.'], ['sage', 'Fixed the install steps in the README.']] },
  { key: 'relay', dm: 'relay', lines: [['relay', '4 tickets were triaged today.']] },
  { key: 'mira', dm: 'mira', lines: [['mira', 'Can you review the Friday report?'], ['me', 'I’ll keep an eye on Friday’s report.']] },
  { key: 'old1', dm: 'echo', hidden: true, lines: [['echo', 'Archived.']] },
  { key: 'old2', name: 'October retro', members: ['scout', 'ledger'], lead: 'scout', outcome: 'Close out the October retrospective', hidden: true, lines: [['scout', 'Archived.']] },
]

/** Work sessions of the lab: the Session page lists them. */
const DEMO_SESSIONS = [
  { key: 's1', title: 'Fix login timeout', agent: 'atlas', task: 'CAN-142', project: 'launch', checkpoints: ['After reproducing', 'Before the fix'] },
  { key: 's2', title: 'Tidy Q4 report', agent: 'ledger', project: 'finance', checkpoints: [] },
  { key: 's3', title: 'Default workspace', agent: 'scout', checkpoints: [] },
] as const

function charter(spaceId: string, owner: string, autonomyLevel: number) {
  return {
    role: { title: 'Agent' }, purpose: 'Work with the team.', domains: [], accountabilities: [], duties: [],
    autonomy: { 'read': 4, 'write-domain': autonomyLevel, 'task': autonomyLevel, 'message-agent': autonomyLevel, 'message-human': autonomyLevel, 'external-send': 1, 'merge-deploy': 1, 'spend': 0, 'workforce': autonomyLevel },
    budget: {}, scopes: [], escalation: [{ kind: 'human' as const, principal: owner }], quietHours: [], presetId: 'default',
    personaPage: { spaceId, pageId: 'persona' }, kpis: [],
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { home: { type: 'string' }, password: { type: 'string' }, owner: { type: 'string', default: 'Chika Komari' } } })
  if (values.home === undefined || values.password === undefined) throw new Error('usage: seed-comms-demo --home <empty directory> --password <owner password>')
  const home = resolve(values.home)
  const defaults = new Set([resolve(homedir(), '.dsh'), ...process.env.DSH_HOME === undefined ? [] : [resolve(process.env.DSH_HOME)]])
  if (defaults.has(home)) throw new Error(`refusing to seed the default home ${home}; pass an isolated directory`)
  await mkdir(join(home, 'storages'), { recursive: true })

  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(home, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json', routes: {} })
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  if (registry.listSpaces().length > 0) throw new Error(`${home} already holds a Space; seed an empty home`)
  const space = await registry.createSpace('Acme')
  const owner = (await registry.inviteMember(space.id, null, values.owner, 'owner', values.password)).principalId
  const people = new Map<string, string>([['me', owner]])
  for (const human of DEMO_HUMANS) people.set(human.key, (await registry.inviteMember(space.id, owner, human.name, 'member', `${values.password}-${human.key}`)).principalId)

  ctx.provide('sessions', { get: () => undefined } as never)
  ctx.provide('tools', { register: () => () => undefined } as never)
  ctx.provide('workingDirectory', { get: () => home } as never)
  ctx.provide('residentToolPolicy', { register: () => () => undefined } as never)
  await ctx.plugin(resident, resident.Config({}))
  await ctx.plugin(humanInbox, humanInbox.Config({}))
  await ctx.plugin(agentBus, agentBus.Config({}))
  await ctx.plugin(spaceChat, spaceChat.Config({}))
  await ctx.plugin(autonomy, autonomy.Config({}))
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  await ctx.plugin(comms, comms.Config({}))

  // The seed is the approver of every charter it writes.
  ctx.residents.registerCharterResolver({ hasPreset: () => true, hasSkill: () => true, hasScope: () => true, hasHuman: () => true, verifyApproval: () => 'accepted' })
  const approval = { kind: 'human' as const, principal: owner, at: new Date(), requestId: 'seed-comms-demo' }
  for (const agent of DEMO_AGENTS) {
    const id = ResidentId(agent.key)
    await ctx.residents.provision({ id, name: agent.name, charter: charter(space.id, owner, 3) } as never, approval)
    people.set(agent.key, id)
  }

  const domain = ctx.workspaceDomain
  const human: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  const actorOf = (key: string): WorkspaceActor => key === 'me' ? human
    : DEMO_AGENTS.some(a => a.key === key) ? { kind: 'agent', id: key, spaceId: space.id } : { kind: 'human', id: people.get(key)!, spaceId: space.id }
  const act = async (name: string, input: unknown, actor: WorkspaceActor = human) => {
    const result = await domain.act(name, input, actor)
    if (!result.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify('reason' in result ? result.reason : null)}`)
    return result.value as string
  }
  const memberRef = (key: string): MemberRef => DEMO_AGENTS.some(a => a.key === key) ? { kind: 'agent', resident: ResidentId(key) } : { kind: 'human', principal: people.get(key)! }

  const channels = new Map<string, string>()
  for (const conv of DEMO_CONVERSATIONS) {
    if (conv.dm !== undefined) {
      const id = await act('createDM', { with: people.get(conv.dm) })
      channels.set(conv.key, id)
    } else {
      const id = await act('createGroup', { name: conv.name, members: conv.members!.map(key => people.get(key)), lead: people.get(conv.lead!), outcome: conv.outcome })
      channels.set(conv.key, id)
    }
    const id = channels.get(conv.key)!
    for (const [speaker, text] of conv.lines) {
      try {
        await act('sendMessage', { conv: id, text }, actorOf(speaker))
      } catch (error) {
        throw new Error(`message in ${conv.key} by ${speaker} failed: ${String(error)}`)
      }
    }
    if (conv.pinned === true || conv.hidden === true) await ctx.spaceChat.setPreference(id as never, { pinned: conv.pinned === true, hidden: conv.hidden === true }, { kind: 'human', principal: owner })
  }

  // Retiring after the conversations exist leaves the direct message read-only.
  for (const agent of DEMO_AGENTS) if (agent.retired === true) await ctx.residents.archive(ResidentId(agent.key), approval)
  const sessions = new Map<string, string>()
  for (const session of DEMO_SESSIONS) {
    const id = await act('createSession', { agent: session.agent, title: session.title, sessionId: `product-${session.key}`, ...'task' in session ? { task: session.task } : {}, ...'project' in session ? { project: session.project } : {} })
    sessions.set(session.key, id)
    for (const title of session.checkpoints) await act('createCheckpoint', { session: id, title })
  }

  // Approvals that carry a tool call expire when the Host restarts, so the one that names a call stays open for the review.
  const post = async (kind: string, agent: string, title: string, body: string, extra: Record<string, unknown> = {}) =>
    (await ctx.humanInbox.post({ kind, to: [owner], from: memberRef(agent), title, body, ...extra } as never)).id
  const call = (session: string, toolName: string, args: string) => ({ toolCall: { sessionId: `product-${session}`, callId: `call-${toolName}-${session}`, toolName, arguments: args } })
  const risk = (level: 'low' | 'medium' | 'high', note: string) => ({ risk: { level, sandboxMode: 'workspace-write', note } })
  // Newest first in the list: the requests are posted in the reverse of the order the page shows them.
  await post('approval', 'atlas', 'Atlas wants to add the 2.0 release to the calendar', 'Adds one calendar event.', { ...risk('low', 'Creates a calendar event.') })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('approval', 'quill', 'Quill wants to write the weekly draft', 'Writes one page.', { ...call('s3', 'write_page', '{"title":"Weekly draft"}'), ...risk('medium', 'Writes inside the Space.') })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('alert', 'quill', 'Access to the sales sheet was denied', 'The Sheets connector needs to be authorized again.', { actions: [{ kind: 'reauth', provider: 'google' }] })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('proposal', 'atlas', 'Review: login timeout fix', '18 new tests.', { review: { spaceId: space.id, taskId: 'CAN-142', attemptId: 'attempt-1', sessionId: 'product-s1' } })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('draft', 'quill', 'Release moves to Dec 3; notify customers?', 'Quill drafted a notice for the customer list.', { draft: { to: ['customers@acme.co'], subject: 'Release date moved to Dec 3', body: 'Hello,\n\nThe v2.0 release moves to December 3 to finish the export fix.\n\nThe Acme team' } })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('question', 'ledger', 'Vendor 1042 has no invoice and needs your call', '3 of 12 seats unused for 90 days.', { question: { questions: [{ id: 'q1', question: 'How should the missing invoice be handled?', header: 'Vendor 1042', options: [{ label: 'Ask the vendor', description: 'Ledger emails the vendor for the invoice.' }, { label: 'Book an estimate' }, { label: 'Skip this month' }], multiSelect: false }] } })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('approval', 'atlas', 'Atlas wants to push to main', '18 tests pass; touches only the auth folder.', { ...risk('high', 'Pushes to the protected branch.') })
  await new Promise(resolve => setTimeout(resolve, 8))
  await post('approval', 'scout', 'Scout wants to run the core package tests', 'Runs in the sandbox for up to 5 minutes.', { ...risk('medium', 'Every shell command counts as risky; this one only reads code and runs tests.') })
  await new Promise(resolve => setTimeout(resolve, 8))
  const o1 = await post('brief', 'scout', 'Competitor research finished', 'Three competitors compared.')
  await post('brief', 'ledger', 'Scheduled run finished', 'The monthly report was refreshed.')
  await post('mention', 'sage', 'Sage mentioned you in Ship v2.4', 'Changelog draft is ready for your review.')
  for (const id of [o1]) await ctx.humanInbox.decide(id, 'done', { kind: 'human', principal: owner })
  await act('grantAllowance', { agent: 'ledger', capability: 'plugin-write', scope: 'hour' })
  await act('grantAllowance', { agent: 'scout', capability: 'terminal-input', scope: 'hour' })

  await domain.flush()
  await ctx.fiber.dispose()
  process.stdout.write(`Seeded ${space.id} in ${home}: ${DEMO_CONVERSATIONS.length} conversations, ${DEMO_SESSIONS.length} sessions. Sign in as '${values.owner}'.\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
})
