/**
 * Fill an isolated harness home with goals that resemble the design lab's seed: one Space, three members, linked
 * projects, key results with progress, and check-ins. Run it before starting the Web Host on the same home:
 *
 *     DSH_HOME=/tmp/goals-demo-home pnpm exec tsx scripts/seed-goals-demo.ts
 *
 * The script refuses to run without an explicit `DSH_HOME` or against the default home `~/.dsh`.
 * @module scripts/seed-goals-demo
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as StorageJson from '@moonweaveai/dsh-storage-json'
import * as StorageDomain from '@moonweaveai/dsh-storage-domain'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as objectives from '@moonweaveai/dsh-experimental-objectives'
import * as humanInbox from '@moonweaveai/dsh-experimental-human-inbox'
import { plannerBlockDomain } from '../packages/experimental/client-ui-home-inbox/src/planner/block-storage.ts'

const DAY = 86_400_000
/** Demo-only password of the seeded members; the home is isolated and throwaway. */
const DEMO_PASSWORD = 'demo-password-1'

/**
 * Resolve the home to seed.
 * @param env - process environment.
 * @returns the absolute home path.
 * Throws when `DSH_HOME` is unset or names the default home.
 */
export function seedHome(env: NodeJS.ProcessEnv): string {
  const raw = env['DSH_HOME']
  if (raw === undefined || raw.trim() === '') throw new Error('Set DSH_HOME to an isolated directory; the seed never touches the default home.')
  const home = resolve(raw)
  if (home === resolve(homedir(), '.dsh') || home === resolve(homedir())) throw new Error(`Refusing to seed the default home ${home}.`)
  return home
}

/**
 * Seed goals into the home.
 * @param home - isolated home from {@link seedHome}.
 * @returns the id of the Space that holds the demo data.
 */
export async function seed(home: string): Promise<string> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(home, 'storages') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(objectives)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Org')
  const ada = (await registry.inviteMember(space.id, null, 'Ada', 'owner', DEMO_PASSWORD)).principalId
  const bo = (await registry.inviteMember(space.id, ada, 'Bo', 'member', DEMO_PASSWORD)).principalId
  const cy = (await registry.inviteMember(space.id, ada, 'Cy', 'member', DEMO_PASSWORD)).principalId
  const human = (principal: string) => ({ kind: 'human', principal }) as const
  const now = Date.now()
  const period = { startsAt: now - 30 * DAY, endsAt: now + 60 * DAY }
  const goal = async (title: string, owner: string, confidence: 'on-track' | 'at-risk' | 'off-track', description?: string) =>
    objectives.ObjectiveId((await ctx.objectives.createObjective({
      title, owner: human(owner), period, state: 'active', confidence, createdBy: human(owner), ...description === undefined ? {} : { description },
    })).id)
  const measure = async (
    id: ReturnType<typeof objectives.ObjectiveId>, title: string, start: number, target: number, current: number, unit: string, who: string,
  ) => {
    await ctx.objectives.createKeyResult({ objectiveId: id, title, target: { kind: 'number', start, goal: target, unit }, current }, human(who))
  }
  const growth = await goal('Double weekly active users', ada, 'on-track', 'Grow the product with teams that return every week.')
  await measure(growth, 'Weekly active users', 1200, 2400, 1900, 'users', ada)
  await measure(growth, 'Activation rate', 20, 40, 31, '%', ada)
  const quality = await goal('Ship v7 with no P1 bugs', bo, 'at-risk')
  await measure(quality, 'Open P1 bugs', 12, 0, 5, 'bugs', bo)
  await ctx.objectives.postCheckIn({ objectiveId: quality, text: 'Two blockers remain in sync.', confidence: 'at-risk' }, human(bo))
  const people = await goal('Hire two designers', cy, 'off-track')
  await measure(people, 'Offers accepted', 0, 2, 0, 'offers', cy)
  await seedWorkday(ctx, space.id, { ada, bo, cy })
  await ctx.fiber.dispose()
  return space.id
}

/**
 * Seed the Home page: an agent, a project, dated tasks, calendar blocks, and requests that wait for Ada.
 * @param ctx - context that already holds the Space registry.
 * @param spaceId - the demo Space.
 * @param members - principal ids of the seeded members.
 */
async function seedWorkday(
  ctx: Context, spaceId: string, members: { readonly ada: string; readonly bo: string; readonly cy: string },
): Promise<void> {
  const registry = ctx.spaceRegistry
  const now = Date.now()
  const at = (hours: number, minutes = 0): Date => {
    const date = new Date(now)
    date.setHours(hours, minutes, 0, 0)
    return date
  }
  const project = (await registry.applyProject({ spaceId, actorId: members.ada, action: 'create', requestId: 'seed-launch', project: { title: 'Launch' } })).projectId
  const scout = (await registry.upsertAgent({
    spaceId, name: 'Scout', duty: 'Research', instructions: '', modelId: 'cantilune/default', toolPreset: 'read', mayOwnTasks: true,
    avatar: { kind: 'monogram' }, shareLevel: 'interact',
  })).id
  const task = async (title: string, due: Date, owner: { person?: string; agent?: string }) => {
    await registry.createPage({
      spaceId, actorId: members.ada, requestId: `seed-${title}`, title, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', initialTaskProjectId: project,
      ...owner.agent === undefined ? {} : { assigneeAgentId: owner.agent },
      taskAgreement: { requestId: `seed-${title}`, objective: title, acceptanceCriteria: '', ...owner.person === undefined ? {} : { ownerPersonId: owner.person }, dueAt: due.toISOString() },
    })
  }
  await task('Send the launch report', at(17), { person: members.ada })
  await task('Review the pricing page', at(15), { agent: scout })
  await task('Collect partner feedback', new Date(now - 86_400_000), { person: members.ada })
  await task('Plan the offsite', new Date(now + 3 * 86_400_000), { person: members.ada })
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  await blocks.transaction((tx) => {
    const put = (title: string, kind: 'event' | 'focus', start: Date, end: Date) => {
      const id = randomUUID()
      tx.table('blocks').put(id, { id, spaceId, principalId: members.ada, title, kind, start: start.toISOString(), end: end.toISOString(), revision: 1 } as never)
    }
    put('Launch standup', 'event', at(9, 30), at(10))
    put('Deep work: pricing', 'focus', at(13), at(15))
  })
  const stub = new Proxy({}, { get: (_target, key) => key === 'get' ? () => undefined : key === 'list' ? () => [] : () => () => undefined })
  ctx.provide('residents', stub as never)
  ctx.provide('residentBindings', stub as never)
  await ctx.plugin(humanInbox)
  const from = { kind: 'human', principal: members.bo } as const
  const post = (kind: 'approval' | 'question' | 'draft', title: string, body: string, extra: object) =>
    ctx.humanInbox.post({ kind, to: [members.ada], from: from, title, body, ...extra })
  await post('approval', 'Send the contract to Acme', 'Bo wants to send the signed contract.', {
    risk: { level: 'high', sandboxMode: 'workspace-write', note: 'Sends a document outside the workspace.' },
  })
  await post('question', 'Which headline should we ship?', 'Two headlines tested equally.', {
    question: { questions: [{ id: 'q1', question: 'Which headline?', options: [{ label: 'Calm' }, { label: 'Bold' }] }] },
  })
  await post('draft', 'Reply to the investor update', 'A short reply is ready.', { draft: { to: ['investor@example.com'], subject: 'Update', body: 'Thanks for the note.' } })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const spaceId = await seed(seedHome(process.env))
  console.log(`Seeded goals into Space ${spaceId}. Set the Goals plugin spaceId to this value.`)
}
