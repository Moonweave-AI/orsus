/**
 * Fill an isolated Orsus home with lab-like projects, tasks, milestones, and calendar blocks for visual review.
 * Usage: `pnpm tsx scripts/seed-work-demo.ts --home <empty-or-scratch-dir>`.
 *
 * The script writes through the real work actions into `<home>/storages`, so the Web Host started with the same
 * `ORSUS_HOME` serves the rows. It refuses the default home, creates the Space `Demo` with the owner `Ada` when the home
 * has no Space, and prints no credentials. The demo owner password is the fixed test value {@link DEMO_PASSWORD}.
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as storageJson from '@moonweaveai/orsus-storage-json'
import * as storageDomain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { localDayOf } from '@moonweaveai/orsus-util-time'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import * as work from '@moonweaveai/orsus-experimental-workspace-work'
import { DEMO_BLOCKS, DEMO_LABELS, DEMO_MILESTONES, DEMO_PROJECTS, DEMO_TASKS, DEMO_TASK_LABELS } from './seed-work-demo.data.ts'

/** Fixed test password of the demo owner in an isolated home. */
export const DEMO_PASSWORD = 'demo-password-only'

/**
 * Resolve the isolated home from argv and refuse the default home.
 * @param argv - arguments after the script name.
 * @param defaultHome - the product default home that must never be seeded.
 * @returns the absolute home directory.
 */
export function homeFromArgs(argv: readonly string[], defaultHome = join(homedir(), '.orsus')): string {
  const at = argv.indexOf('--home')
  const value = at < 0 ? undefined : argv[at + 1]
  if (value === undefined || value === '') throw new Error('seed-work-demo: pass --home <isolated directory>')
  const home = resolve(value)
  if (home === resolve(defaultHome) || home === resolve(homedir(), '.dsh')) throw new Error('seed-work-demo: refusing to seed the default home; pass an isolated directory')
  return home
}

/** One action the seed runs, in order. */
export interface SeedStep { readonly name: string; readonly input: Record<string, unknown> }

/**
 * Build the ordered action list of the demo.
 * @param today - UTC epoch day the day offsets count from.
 * @returns labels and projects first, then tasks, milestones, and blocks.
 */
export function seedSteps(today: number): readonly SeedStep[] {
  return [
    ...DEMO_LABELS.map(({ id, name, color }) => ({ name: 'label.create', input: { id, name, color } })),
    ...DEMO_PROJECTS.map(({ id, name, lead, members, health, due, hue, goal, kr, description }) => ({
      name: 'createProject',
      input: {
        id, name, lead, members: [...members], health, due: today + due, hue, description,
        ...goal === undefined ? {} : { goal },
        ...kr === undefined ? {} : { kr },
      },
    })),
    ...DEMO_TASKS.map(({
      id, title, status, prio, assignee, project, due, start, est, blocked, blockedBy, relates, recurring, desc, subs,
    }) => ({
      name: 'createTask',
      input: {
        id, title, status, prio, assignee, project, labels: DEMO_TASK_LABELS[id] ?? [],
        due: due === null ? null : today + due, start: due === null ? null : today + (start ?? due - 4),
        ...est === undefined ? {} : { est },
        // A demo dependency is recorded without the blocked mark unless the task itself declares one.
        ...blocked === undefined && blockedBy === undefined ? {} : { blocked: blocked ?? false },
        ...blockedBy === undefined ? {} : { blockedBy: [...blockedBy] },
        ...relates === undefined ? {} : { relates: [...relates] },
        ...recurring === undefined ? {} : { recurring },
        ...desc === undefined ? {} : { desc },
        ...subs === undefined ? {} : { subs: subs.map(sub => ({ ...sub })) },
      },
    })),
    ...DEMO_MILESTONES.map(({ id, project, title, at }) => ({ name: 'createMilestone', input: { id, project, title, at: today + at } })),
    ...DEMO_BLOCKS.map(block => ({ name: 'createBlock', input: { ...block, day: today + block.day } })),
  ]
}

/**
 * Seed the home.
 * @param home - isolated home directory.
 * @param now - current epoch milliseconds.
 * @returns the number of actions applied.
 */
export async function seed(home: string, now: number): Promise<number> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(home, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json' })
  await ctx.plugin(SpaceRegistry)
  ctx.provide('humanInbox', { post: () => Promise.reject(new Error('seed: no inbox')), onChange: () => () => {}, registerApproverPolicy: () => () => {} } as never)
  ctx.provide('residents', { get: () => undefined } as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.root.accessor('invocation', { get: () => undefined })
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  await ctx.plugin(work, work.Config({}))
  const registry = ctx.spaceRegistry
  const existing = registry.listSpaces()[0]
  const space = existing ?? await registry.createSpace('Demo')
  const owner = existing === undefined
    ? (await registry.inviteMember(space.id, null, 'Ada', 'owner', DEMO_PASSWORD)).principalId
    : registry.listMembers(space.id).find(member => member.role === 'owner')?.principalId
  if (owner === undefined) throw new Error('seed-work-demo: the Space has no owner')
  let applied = 0
  for (const step of seedSteps(localDayOf(now))) {
    const result = await ctx.workspaceDomain.act(step.name, step.input, { kind: 'human', id: owner, spaceId: space.id })
    if (!result.ok) throw new Error(`seed-work-demo: ${step.name} failed with ${result.status}`)
    applied += 1
  }
  await ctx.fiber.dispose()
  return applied
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const applied = await seed(homeFromArgs(process.argv.slice(2)), Date.now())
  process.stdout.write(`seed-work-demo: applied ${applied} actions\n`)
}
