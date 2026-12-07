import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import SpaceRegistry, { SpaceStateError } from '../src/index.ts'
import { viewRecord } from '../src/spec.ts'
import { MAX_VIEW_CONFIG_CHARS, ViewKindRegistry, isLegacyViewKind } from '../src/view-config.ts'
import type { ViewConfig } from '../src/view-config.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function open(backend: JsonStorageBackend): Promise<{ ctx: Context; registry: SpaceRegistry }> {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  return { ctx, registry: ctx.spaceRegistry }
}

async function boot() {
  const directory = await mkdtemp(join(tmpdir(), 'space-views-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const backend = new JsonStorageBackend(directory)
  cleanups.push(() => backend.close())
  const first = await open(backend)
  const space = await first.registry.createSpace('Views')
  const { page } = await first.registry.createPage({ spaceId: space.id, title: 'Tasks', kind: 'organization',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const { database, view } = await first.registry.defineDatabase(page.id, [
    { name: 'Stage', type: 'status' }, { name: 'Start', type: 'date' }, { name: 'Due', type: 'date' },
  ], 'owner')
  const [stage, start, due] = database.properties.map(property => property.id) as [string, string, string]
  const reopen = async (): Promise<SpaceRegistry> => {
    await first.ctx.fiber.dispose()
    return (await open(backend)).registry
  }
  return { registry: first.registry, space, page, database, view, stage, start, due, reopen }
}

const flat = { filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null } as const

describe('ViewKindRegistry', () => {
  const always = () => true

  it('reports a throwing validator as a validator failure carrying the thrown value', () => {
    const registry = new ViewKindRegistry()
    const boom = new Error('boom')
    registry.register('fragile', { validate: () => { throw boom } })
    registry.register('careless', { validate: () => { throw 'plain' } })
    expect(registry.check('fragile', {}, always)).toEqual({ ok: false, code: 'view/validator-failed', cause: boom,
      message: "view kind 'fragile': its validator failed (boom); the view was not saved" })
    expect(registry.check('careless', {}, always)).toEqual({ ok: false, code: 'view/validator-failed', cause: 'plain',
      message: "view kind 'careless': its validator failed (plain); the view was not saved" })
  })

  it('recognizes the kinds the shipped database page renders', () => {
    expect(isLegacyViewKind('dashboard')).toBe(true)
    expect(isLegacyViewKind('gantt')).toBe(false)
  })

  it('accepts a missing configuration only for kinds that keep the flat fields', () => {
    const registry = new ViewKindRegistry()
    for (const kind of ['table', 'board', 'calendar', 'list', 'form', 'gallery', 'timeline', 'chart', 'dashboard']) {
      expect(registry.check(kind, null, always), kind).toEqual({ ok: true })
    }
    for (const kind of ['gantt', 'workload', 'activity']) {
      expect(registry.check(kind, null, always)).toMatchObject({ ok: false, code: 'view/invalid-config', message: /requires a configuration/ })
    }
  })

  it('refuses a configuration on the flat-only kinds', () => {
    const registry = new ViewKindRegistry()
    expect(registry.check('chart', { a: 1 }, always)).toMatchObject({ ok: false, code: 'view/invalid-config', message: /flat view fields/ })
  })

  it.each<[string, ViewConfig]>([
    ['table', { columns: ['a'], sort: [{ property: 'a', direction: 'desc' }], filter: [{ property: 'a', equals: 'x' }], groupBy: 'a' }],
    ['list', { groupBy: 'a', columns: ['a', 'b'], expandSubtasks: true, filter: [] }],
    ['board', { columnBy: 'a', swimlaneBy: 'b', wipLimits: { Doing: 3 }, filter: [] }],
    ['gantt', { start: 'a', due: 'b', dependencies: 'project-graph' }],
    ['gantt', { start: 'a', due: 'b', dependencies: 'c' }],
    ['calendar', { date: 'a', includeRituals: false }],
    ['calendar', { date: ['a', 'b'], colorBy: 'c', includeRituals: true }],
    ['workload', { capacity: { kind: 'fixed', hoursPerWeek: 32 }, window: 'week', members: { kind: 'all' } }],
    ['workload', { capacity: { kind: 'property', property: 'a' }, window: 'month', members: { kind: 'selected', memberIds: ['m'] } }],
    ['form', { fields: ['a'], submitter: 'guests', onSubmit: ['automation-1'] }],
    ['activity', { actions: [], actors: { kind: 'agents' } }],
    ['activity', { actions: ['page-edit'], actors: { kind: 'humans' } }],
  ])('accepts a valid %s configuration', (kind, config) => {
    expect(new ViewKindRegistry().check(kind, config, ref => ['a', 'b', 'c'].includes(ref))).toEqual({ ok: true })
  })

  it.each<[string, ViewConfig, RegExp]>([
    ['board', { columnBy: 'a', wipLimits: { Doing: 0 }, filter: [] }, /wipLimits/],
    ['board', { columnBy: '', wipLimits: {}, filter: [] }, /columnBy/],
    ['board', { columnBy: 'a', wipLimits: {}, filter: [], extra: 1 }, /Unrecognized key/],
    ['list', { groupBy: 'a', columns: [], expandSubtasks: 'yes', filter: [] }, /expandSubtasks/],
    ['gantt', { start: 'a', due: 'b' }, /dependencies/],
    ['calendar', { date: ['a'], includeRituals: true }, /date/],
    ['workload', { capacity: { kind: 'fixed', hoursPerWeek: 0 }, window: 'week', members: { kind: 'all' } }, /hoursPerWeek/],
    ['workload', { capacity: { kind: 'fixed', hoursPerWeek: 8 }, window: 'year', members: { kind: 'all' } }, /window/],
    ['workload', { capacity: { kind: 'fixed', hoursPerWeek: 8 }, window: 'week', members: { kind: 'robots' } }, /members/],
    ['form', { fields: ['a'], submitter: 'anyone', onSubmit: [] }, /submitter/],
    ['activity', { actions: [''], actors: { kind: 'all' } }, /actions/],
    ['table', { columns: [], sort: [{ property: 'a', direction: 'up' }], filter: [] }, /direction/],
  ])('refuses an invalid %s configuration', (kind, config, message) => {
    const result = new ViewKindRegistry().check(kind, config, always)
    expect(result).toMatchObject({ ok: false, code: 'view/invalid-config' })
    expect(JSON.stringify(result)).toMatch(message)
  })

  it('refuses properties that the database does not define but accepts literal choices', () => {
    const registry = new ViewKindRegistry()
    const known = (ref: string) => ref === 'a'
    expect(registry.check('gantt', { start: 'a', due: 'ghost', dependencies: 'project-graph' }, known))
      .toMatchObject({ ok: false, code: 'view/invalid-config', message: /unknown property ghost/ })
    expect(registry.check('gantt', { start: 'a', due: 'a', dependencies: 'project-graph' }, known)).toEqual({ ok: true })
    expect(registry.check('list', { groupBy: 'a', columns: ['a'], expandSubtasks: false,
      filter: [{ property: 'x', equals: '1' }, { property: 'y', equals: '1' }] }, known))
      .toMatchObject({ ok: false, message: /unknown property x, y/ })
    expect(registry.check('workload', { capacity: { kind: 'fixed', hoursPerWeek: 8 }, window: 'week', members: { kind: 'all' } }, () => false))
      .toEqual({ ok: true })
  })

  it('refuses an unknown kind and an oversized configuration', () => {
    const registry = new ViewKindRegistry()
    expect(registry.check('swimlane', null, always)).toMatchObject({ ok: false, code: 'view/unknown-kind' })
    expect(registry.has('swimlane')).toBe(false)
    expect(registry.has('board')).toBe(true)
    const huge = { start: 'a', due: 'b', dependencies: 'x'.repeat(MAX_VIEW_CONFIG_CHARS) }
    expect(registry.check('gantt', huge, always)).toMatchObject({ ok: false, code: 'view/invalid-config', message: /exceeds/ })
  })

  it('registers a plugin kind once and removes it with the disposer', () => {
    const registry = new ViewKindRegistry()
    const spec = { validate: (config: ViewConfig | null) => config?.ok === true ? null : 'ok must be true', propertyRefPaths: ['lanes[].by', 'color'] }
    const dispose = registry.register('mind-map', spec)
    expect(registry.has('mind-map')).toBe(true)
    expect(registry.check('mind-map', { ok: true, lanes: [{ by: 'a' }], color: 'a' }, ref => ref === 'a')).toEqual({ ok: true })
    expect(registry.check('mind-map', { ok: false }, always)).toMatchObject({ ok: false, message: /ok must be true/ })
    expect(registry.check('mind-map', null, always)).toMatchObject({ ok: false })
    expect(() => registry.register('mind-map', spec)).toThrow(/already registered/)
    expect(() => registry.register('board', spec)).toThrow(/already registered/)
    expect(() => registry.register('Mind Map', spec)).toThrow(/kebab-case/)
    dispose()
    expect(registry.has('mind-map')).toBe(false)
    const replacement = registry.register('mind-map', { validate: () => null })
    expect(registry.check('mind-map', { any: ['thing'] }, () => false)).toEqual({ ok: true })
    dispose()
    expect(registry.has('mind-map')).toBe(true)
    replacement()
    expect(registry.has('mind-map')).toBe(false)
  })

  it('renames the property references of known kinds and leaves other fields and unknown kinds untouched', () => {
    const registry = new ViewKindRegistry()
    const rename = (ref: string) => `${ref}'`
    expect(registry.rename('board', { columnBy: 'a', swimlaneBy: 'b', wipLimits: { a: 1 }, filter: [{ property: 'c', equals: 'a' }] }, rename))
      .toEqual({ columnBy: "a'", swimlaneBy: "b'", wipLimits: { a: 1 }, filter: [{ property: "c'", equals: 'a' }] })
    expect(registry.rename('board', { columnBy: 'a', wipLimits: {}, filter: [] }, rename))
      .toEqual({ columnBy: "a'", wipLimits: {}, filter: [] })
    expect(registry.rename('calendar', { date: ['a', 'b'], colorBy: 'c', includeRituals: true }, rename))
      .toEqual({ date: ["a'", "b'"], colorBy: "c'", includeRituals: true })
    expect(registry.rename('gantt', { start: 'a', due: 'b', dependencies: 'project-graph' }, rename))
      .toEqual({ start: "a'", due: "b'", dependencies: 'project-graph' })
    expect(registry.rename('workload', { capacity: { kind: 'property', property: 'a' }, window: 'week', members: { kind: 'all' } }, rename))
      .toEqual({ capacity: { kind: 'property', property: "a'" }, window: 'week', members: { kind: 'all' } })
    expect(registry.rename('workload', { capacity: { kind: 'fixed', hoursPerWeek: 8 }, window: 'week', members: { kind: 'all' } }, rename))
      .toEqual({ capacity: { kind: 'fixed', hoursPerWeek: 8 }, window: 'week', members: { kind: 'all' } })
    expect(registry.rename('activity', { actions: ['a'], actors: { kind: 'all' } }, rename))
      .toEqual({ actions: ['a'], actors: { kind: 'all' } })
    expect(registry.rename('board', null, rename)).toBeNull()
    expect(registry.rename('chart', null, rename)).toBeNull()
    expect(registry.rename('swimlane', { columnBy: 'a' }, rename)).toEqual({ columnBy: 'a' })
  })

  it('keeps malformed locations unchanged while renaming', () => {
    const registry = new ViewKindRegistry()
    registry.register('odd', { validate: () => null, propertyRefPaths: ['rows[].cell', 'single', 'nested.deep', 'tags[]'] })
    const rename = (ref: string) => `${ref}'`
    const config = { rows: [{ cell: 'a' }, 7, { other: 1 }], single: 4, nested: 'x', tags: ['a', 1, 'b'] }
    expect(registry.rename('odd', config, rename)).toEqual({ rows: [{ cell: "a'" }, 7, { other: 1 }], single: 4, nested: 'x', tags: ["a'", 1, "b'"] })
    expect(registry.rename('odd', { rows: 'text', nested: { deep: ['a', 7] } }, rename)).toEqual({ rows: 'text', nested: { deep: ["a'", 7] } })
    expect(registry.rename('odd', {}, rename)).toEqual({})
  })
})

describe('saved view configuration in the Space ledger', () => {
  it('keeps the table view and its flat fields exactly as before', async () => {
    const { registry, space, page, view, stage } = await boot()
    expect(view).toMatchObject({ kind: 'table', config: null, name: '表格', filterPropertyId: null, groupPropertyId: null })
    const saved = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Filtered', kind: 'table',
      filterPropertyId: stage, filterEquals: 'Doing', sortPropertyId: stage, groupPropertyId: null })
    expect(saved).toMatchObject({ kind: 'table', config: null, filterPropertyId: stage, filterEquals: 'Doing' })
    const renamed = await registry.saveView({ ...saved, name: 'Renamed' }, saved.id, 'owner')
    expect(renamed).toMatchObject({ id: saved.id, name: 'Renamed', config: null, filterEquals: 'Doing' })
    expect(registry.snapshot(space.id).views.map(item => item.id).sort()).toEqual([view.id, saved.id].sort())
    for (const kind of ['board', 'calendar', 'list', 'gallery', 'timeline', 'chart', 'form', 'dashboard']) {
      const saved = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: kind, kind, ...flat })
      expect(saved).toMatchObject({ kind, config: null })
    }
  })

  it('parses legacy stored records without a configuration field', () => {
    const legacy = { spaceId: 's', databasePageId: 'd', name: 'Old', kind: 'board', filterPropertyId: null, filterEquals: null, sortPropertyId: null }
    expect(viewRecord.parse(legacy)).toMatchObject({ kind: 'board', config: null, groupPropertyId: null })
    expect(viewRecord.parse({ ...legacy, kind: 'from-the-future', config: { n: [1, { m: null }] } }))
      .toMatchObject({ kind: 'from-the-future', config: { n: [1, { m: null }] } })
  })

  it('stores and returns a typed configuration for each new kind', async () => {
    const { registry, space, page, stage, start, due } = await boot()
    const configs: [string, ViewConfig][] = [
      ['gantt', { start, due, dependencies: 'project-graph' }],
      ['board', { columnBy: stage, wipLimits: { Doing: 2 }, filter: [] }],
      ['list', { groupBy: '$status', columns: [stage], expandSubtasks: true, filter: [{ property: '$assigneeAgentId', equals: 'a' }] }],
      ['calendar', { date: [start, due], includeRituals: false }],
      ['workload', { capacity: { kind: 'fixed', hoursPerWeek: 40 }, window: 'week', members: { kind: 'all' } }],
      ['form', { fields: [stage], submitter: 'members', onSubmit: [] }],
      ['activity', { actions: [], actors: { kind: 'all' } }],
    ]
    for (const [kind, config] of configs) {
      const saved = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: kind, kind, config, ...flat })
      expect(saved).toMatchObject({ kind, config })
      expect(registry.snapshot(space.id).views.find(item => item.id === saved.id)).toMatchObject({ kind, config })
    }
  })

  it('keeps a view writable after a property its configuration names is removed', async () => {
    const { registry, space, page, database, stage, start } = await boot()
    const config = { columnBy: stage, wipLimits: {}, filter: [] }
    const stored = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Board', kind: 'board', config, ...flat })
    await registry.removePropertyDefinition({ pageId: page.id, scope: 'database', propertyId: stage,
      expectedRevision: database.revision, actorId: 'owner' })
    const { config: _omitted, ...withoutConfig } = stored
    const renamed = await registry.saveView({ ...withoutConfig, name: 'Renamed' }, stored.id, 'owner')
    expect(renamed).toMatchObject({ name: 'Renamed', config })
    const resent = await registry.saveView({ ...stored, name: 'Resent' }, stored.id, 'owner')
    expect(resent).toMatchObject({ name: 'Resent', config })
    await expect(registry.saveView({ ...stored, config: { columnBy: stage, wipLimits: { Doing: 1 }, filter: [] } }, stored.id, 'owner'))
      .rejects.toThrow(/unknown property/)
    await expect(registry.saveView({ ...stored, config: { columnBy: start, wipLimits: {}, filter: [] } }, stored.id, 'owner'))
      .resolves.toMatchObject({ config: { columnBy: start } })
  })

  it('refuses invalid, dangling, unregistered, and mismatched writes without changing the stored view', async () => {
    const { registry, space, page, view, stage, start } = await boot()
    const base = { spaceId: space.id, databasePageId: page.id, name: 'V', ...flat }
    await expect(registry.saveView({ ...base, kind: 'gantt', config: null })).rejects.toMatchObject({ code: 'view/invalid-config' })
    await expect(registry.saveView({ ...base, kind: 'gantt', config: { start, due: 'ghost', dependencies: 'project-graph' } }))
      .rejects.toThrow(/unknown property ghost/)
    await expect(registry.saveView({ ...base, kind: 'table', config: { columns: [stage], sort: [], filter: [], rows: 1 } }))
      .rejects.toBeInstanceOf(SpaceStateError)
    await expect(registry.saveView({ ...base, kind: 'swimlane', config: null })).rejects.toMatchObject({ code: 'view/unknown-kind' })
    await expect(registry.saveView({ ...base, kind: 'chart', config: { x: 1 } })).rejects.toMatchObject({ code: 'view/invalid-config' })
    await expect(registry.saveView({ ...view, kind: 'gantt' }, view.id)).rejects.toMatchObject({ code: 'view/invalid-config' })
    expect(registry.snapshot(space.id).views).toEqual([expect.objectContaining({ id: view.id, kind: 'table', config: null })])
  })

  it('refuses a write whose plugin validator throws with a typed error that keeps the cause', async () => {
    const { registry, space, page } = await boot()
    const boom = new Error('boom')
    const dispose = registry.registerViewKind('fragile', { validate: () => { throw boom } })
    const write = registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'F', kind: 'fragile', config: {}, ...flat })
    await expect(write).rejects.toBeInstanceOf(SpaceStateError)
    await expect(write).rejects.toMatchObject({ code: 'view/validator-failed', cause: boom })
    expect(registry.snapshot(space.id).views.map(item => item.kind)).toEqual(['table'])
    dispose()
  })

  it('keeps the stored configuration when a rewrite omits it and clears it when the kind changes', async () => {
    const { registry, space, page, stage } = await boot()
    const config = { columnBy: stage, wipLimits: { Doing: 2 }, filter: [] }
    const board = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Board', kind: 'board', config, ...flat })
    const filtered = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Board', kind: 'board',
      ...flat, filterPropertyId: stage, filterEquals: 'Doing' }, board.id, 'owner')
    expect(filtered).toMatchObject({ config, filterEquals: 'Doing' })
    const changed = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Board', kind: 'gallery', ...flat }, board.id, 'owner')
    expect(changed).toMatchObject({ kind: 'gallery', config: null })
    const cleared = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Board', kind: 'board', config: null, ...flat }, board.id, 'owner')
    expect(cleared.config).toBeNull()
  })

  it('round-trips a stored view of an unknown kind and refuses to rewrite it until its kind is registered', async () => {
    const { registry, space, page, stage, reopen } = await boot()
    const dispose = registry.registerViewKind('mind-map', {
      validate: config => config !== null && config.root === 'x' ? null : 'root must be x',
      propertyRefPaths: ['by'],
    })
    const stored = await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Map', kind: 'mind-map',
      config: { root: 'x', by: stage, extra: [1, { deep: true }] }, ...flat })
    dispose()
    const restored = await reopen()
    const read = restored.snapshot(space.id).views.find(item => item.id === stored.id)
    expect(read).toMatchObject({ kind: 'mind-map', config: { root: 'x', by: stage, extra: [1, { deep: true }] } })
    await expect(restored.saveView({ ...stored, name: 'Renamed' }, stored.id, 'owner')).rejects.toMatchObject({ code: 'view/unknown-kind' })
    expect(restored.snapshot(space.id).views.find(item => item.id === stored.id)).toEqual(read)
    const registered = restored.registerViewKind('mind-map', { validate: () => null })
    await restored.saveView({ ...stored, name: 'Renamed' }, stored.id, 'owner')
    expect(restored.snapshot(space.id).views.find(item => item.id === stored.id)).toMatchObject({ name: 'Renamed', config: read?.config })
    registered()
  })

  it('renames configuration property references when a database is copied and carries unknown kinds unchanged', async () => {
    const { registry, space, page, database, stage, start, due } = await boot()
    const dispose = registry.registerViewKind('mind-map', { validate: () => null })
    await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Plan', kind: 'gantt',
      config: { start, due, dependencies: 'project-graph' }, ...flat })
    await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Map', kind: 'mind-map', config: { by: stage }, ...flat })
    await registry.saveView({ spaceId: space.id, databasePageId: page.id, name: 'Status', kind: 'board',
      config: { columnBy: '$status', wipLimits: {}, filter: [] }, ...flat })
    dispose()
    const copy = await registry.duplicatePage(page.id)
    const copied = registry.snapshot(space.id).databases.find(row => row.pageId === copy.page.id)
    expect(copied).toBeDefined()
    const ids = new Map(database.properties.map((property, index) => [property.id, copied!.properties[index]!.id]))
    const views = registry.snapshot(space.id).views.filter(item => item.databasePageId === copy.page.id)
    expect(views.find(item => item.name === 'Plan')?.config)
      .toEqual({ start: ids.get(start), due: ids.get(due), dependencies: 'project-graph' })
    expect(views.find(item => item.name === 'Map')).toMatchObject({ kind: 'mind-map', config: { by: stage } })
    expect(views.find(item => item.name === 'Status')?.config).toEqual({ columnBy: '$status', wipLimits: {}, filter: [] })
    expect(views.find(item => item.kind === 'table')).toMatchObject({ config: null })
  })
})
