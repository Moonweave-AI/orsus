/**
 * Fill an isolated harness home with goals that resemble the design lab's seed: one Space, three members, linked
 * projects, key results with progress, and check-ins. Run it before starting the Web Host on the same home:
 *
 *     DSH_HOME=/tmp/goals-demo-home pnpm exec tsx scripts/seed-goals-demo.ts
 *
 * The script refuses to run without an explicit `DSH_HOME` or against the default home `~/.dsh`.
 * @module scripts/seed-goals-demo
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as StorageJson from '@moonweaveai/dsh-storage-json'
import * as StorageDomain from '@moonweaveai/dsh-storage-domain'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as objectives from '@moonweaveai/dsh-experimental-objectives'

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
  await ctx.fiber.dispose()
  return space.id
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const spaceId = await seed(seedHome(process.env))
  console.log(`Seeded goals into Space ${spaceId}. Set the Goals plugin spaceId to this value.`)
}
