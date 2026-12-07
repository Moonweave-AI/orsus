import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import Storage from '@moonweaveai/cantilune-storage'
import * as domainPlugin from '@moonweaveai/cantilune-storage-domain'
import * as jsonStorage from '@moonweaveai/cantilune-storage-json'
import * as sqliteStorage from '@moonweaveai/cantilune-storage-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, createObjectivesPlugin, objectiveDomainSpec } from '../src/index.ts'
import { ada, PERIOD, START } from './harness.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const retained = {
  title: 'Purpose', statement: 'A row an earlier release wrote', metric: 'Weekly releases',
  setBy: { kind: 'human', principal: 'ada' }, updatedAt: 1,
} as const

async function mount(backend: 'json' | 'sqlite', root: string): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  if (backend === 'json') await ctx.plugin(jsonStorage, { root })
  else await ctx.plugin(sqliteStorage, sqliteStorage.Config({ path: join(root, 'storage.db') }))
  await ctx.plugin(domainPlugin, domainPlugin.Config({ backend }))
  return ctx
}

describe.each(['json', 'sqlite'] as const)('stored north star rows on the %s backend', (backend) => {
  it('survive later objective writes and restarts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-objectives-'))
    roots.push(root)

    const seeding = await mount(backend, root)
    const seed = await seeding.storageDomain.open(objectiveDomainSpec)
    await seed.transaction((tx) => { tx.table('north_stars').put('current', retained) })
    await seed.close()
    await seeding.fiber.dispose()

    const writing = await mount(backend, root)
    await writing.plugin(createObjectivesPlugin({ clock: createFakeClock(START) }), Config({}))
    const created = await writing.objectives.createObjective({ title: 'Later write', owner: ada, period: PERIOD })
    await writing.objectives.updateObjective(created.id, { state: 'active' })
    await writing.fiber.dispose()

    const reading = await mount(backend, root)
    const after = await reading.storageDomain.open(objectiveDomainSpec)
    expect(after.table('north_stars').get('current')).toEqual(retained)
    expect(after.table('objectives').get(created.id)?.state).toBe('active')
    await after.close()
    await reading.fiber.dispose()
  })
})
