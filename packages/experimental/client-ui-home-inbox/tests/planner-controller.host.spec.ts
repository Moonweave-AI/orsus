/** Host tests for the Planner controller: authorization, date properties, and capacity lanes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { setAuthorizedSpaceProperty, SpaceStateError } from '@moonweaveai/dsh-space'
import * as plugin from '../src/index.ts'
import { PlannerController, type PlannerControllerConfig } from '../src/planner/controller.ts'
import { plannerBlockDomain } from '../src/planner/block-storage.ts'
import { PlannerBlockId, type PlannerPlaceRequest } from '../src/planner/types.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const NOW = new Date('2026-11-12T15:00:00.000Z')
const SPACE = 'space-1'
const ME = 'principal-me'
const START = '2026-11-12T17:00:00.000Z'
const END = '2026-11-12T18:00:00.000Z'
const roots: Context[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

interface TaskInput {
  readonly id: string
  readonly title?: string
  readonly status?: string | null
  readonly kind?: string
  readonly lifecycle?: string
  readonly owner?: string | null
  readonly createdBy?: string
  readonly primaryProjectId?: string
  readonly assigneeAgentId?: string
  readonly principalKind?: string
  readonly verificationFor?: unknown
  readonly omitMeta?: boolean
  readonly parentId?: string | null
  readonly dueAt?: string | null
  readonly values?: readonly { readonly propertyId: string; readonly text: string }[]
  readonly omitPageMeta?: boolean
  readonly bareMeta?: boolean
}

interface Options {
  readonly tasks?: readonly TaskInput[]
  readonly projects?: readonly {
    readonly projectId: string
    readonly purpose?: 'inbox'
    readonly title?: string
    readonly milestones?: readonly object[]
  }[]
  readonly properties?: readonly { readonly id: string; readonly type: string }[]
  readonly pageProperties?: Readonly<Record<string, readonly { readonly id: string; readonly type: string }[]>>
  readonly residents?: readonly ResidentView[]
  readonly config?: Partial<PlannerControllerConfig['planner']> & { readonly ledgerReadLimit?: number }
  readonly invocation?: object | undefined
  readonly deniedPersona?: readonly string[]
  readonly brokenPersona?: boolean
  readonly ledger?: Record<string, readonly { readonly cost?: number }[]>
  readonly threads?: Record<string, readonly { readonly state: string; readonly kind: string }[]>
  readonly principals?: readonly { readonly id: string; readonly kind: string; readonly displayName?: string }[]
  readonly agents?: readonly { readonly id: string; readonly name: string }[]
  readonly directoryAgents?: readonly { readonly id: string; readonly name: string }[]
  readonly queuedWrite?: Promise<void>
  readonly setProperty?: (
    pageId: string,
    propertyId: string,
    text: string,
    actorId: string,
    expected: string | null,
  ) => Promise<{ stored: boolean; previewId: string | null }>
}

function resident(id: string, patch: { state?: ResidentView['state']; spaceId?: string; budget?: ResidentView['charter']['budget'] } = {}): ResidentView {
  return {
    id: ResidentId(id), name: `Resident ${id}`, state: patch.state ?? 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: ResidentId(id), revision: 1, role: { title: 'Analyst' }, purpose: '', domains: [], accountabilities: [],
      duties: [], autonomy: {}, budget: patch.budget ?? {}, scopes: [], escalation: [], quietHours: [], presetId: 'p',
      personaPage: { spaceId: patch.spaceId ?? SPACE, pageId: `persona-${id}` }, kpis: [],
    },
  } as never
}

async function fixture(options: Options = {}, media?: MemoryStorageMedia) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const tasks = options.tasks ?? [{ id: 'task-1', title: 'Write the note' }]
  const properties = options.properties ?? [{ id: 'start', type: 'date' }, { id: 'end', type: 'date' }]
  const snapshot = vi.fn(() => ({
    pages: tasks.map(task => ({
      id: task.id, kind: task.kind ?? 'task', lifecycle: task.lifecycle ?? 'active', status: task.status === undefined ? 'queued' : task.status,
      title: task.title ?? task.id, parentId: task.parentId === undefined ? 'database-1' : task.parentId,
      assigneeAgentId: task.assigneeAgentId ?? null, dueAt: task.dueAt ?? null,
    })),
    taskMeta: tasks.filter(task => task.omitMeta !== true).map(task => ({
      pageId: task.id,
      ownerPrincipalId: task.owner === undefined ? ME : task.owner,
      ...(task.verificationFor === undefined ? {} : { verificationFor: task.verificationFor }),
    })),
    projects: (options.projects ?? []).map(project => ({ title: project.projectId, milestones: [], ...project })),
    taskRelations: tasks.map(task => ({ taskPageId: task.id, primaryProjectId: task.primaryProjectId ?? null })),
    principals: options.principals ?? [{
      id: ME,
      kind: tasks.find(task => task.principalKind !== undefined)?.principalKind ?? 'local-user',
    }],
    propertyValues: tasks.flatMap(task => (task.values ?? []).map(value => ({
      pageId: task.id, propertyId: value.propertyId, text: value.text,
    }))),
    pageMeta: [
      { pageId: 'decoy', properties: [{ id: 'start', type: 'text' }] },
      ...tasks.flatMap((task) => {
        if (task.omitPageMeta === true) return []
        if (task.bareMeta === true) return [{ pageId: task.id }]
        return [{ pageId: task.id, createdBy: task.createdBy, properties: options.pageProperties?.[task.id] ?? [] }]
      }),
    ],
    ...(options.agents === undefined ? {} : { agents: options.agents }),
    ...(options.directoryAgents === undefined ? {} : { directoryAgents: options.directoryAgents }),
    databases: [
      { pageId: 'other-db', properties: [{ id: 'start', type: 'text' }] },
      { pageId: 'database-1', properties },
    ],
  }))
  const write = options.setProperty ?? (() => Promise.resolve({ stored: true, previewId: null }))
  const setProperty = vi.fn(async (
    pageId: string, propertyId: string, text: string, actorId: string, expected: string | null, _previewId: null, authorize: () => void,
  ) => {
    await options.queuedWrite
    authorize()
    return await write(pageId, propertyId, text, actorId, expected)
  })
  const assertPageAction = vi.fn((pageId: string) => {
    if (options.brokenPersona === true) throw new Error('registry offline')
    if (options.deniedPersona?.some(id => pageId === `persona-${id}`) === true) throw new SpaceStateError('page/forbidden', 'denied')
  })
  ctx.provide('spaceRegistry', { snapshot, [setAuthorizedSpaceProperty]: setProperty, assertPageAction } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const residents = options.residents ?? []
  ctx.provide('residents', {
    list: () => residents,
    threads: (id: string) => options.threads?.[id] ?? [],
  } as never)
  const ledger = vi.fn((id: string) => Promise.resolve(options.ledger?.[id] ?? []))
  ctx.provide('duties', { ledger } as never)
  const config: PlannerControllerConfig = {
    home: { ledgerReadLimit: options.config?.ledgerReadLimit ?? 1000 },
    planner: {
      blockStartPropertyId: options.config?.blockStartPropertyId ?? 'start',
      blockEndPropertyId: options.config?.blockEndPropertyId ?? 'end',
    },
  }
  await mountMemoryStorageDomain(ctx, media === undefined ? {} : { media })
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  return { controller: new PlannerController(ctx, { ...config, blocks }), ctx, blocks, setProperty, ledger, snapshot, assertPageAction }
}

const signal = () => new AbortController().signal
const request = (patch: Partial<PlannerPlaceRequest> = {}): PlannerPlaceRequest => ({
  pageId: 'task-1', start: START, end: END, expectedStart: null, expectedEnd: null, ...patch,
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = await fixture({ invocation: undefined })
    await expect(controller.getView(signal())).rejects.toMatchObject({ code: 'planner/unauthenticated', details: { reason: 'invocation context is missing' } })
  })

  it('refuses a peer that is not a signed-in member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = await fixture()
    await expect(controller.place(request(), signal())).rejects.toMatchObject({ code: 'planner/unauthenticated' })
  })
})

describe('the view', () => {
  it('lists the member\'s active tasks and reads stored date texts', async () => {
    const { controller, snapshot } = await fixture({
      tasks: [
        { id: 'b', title: 'Beta', values: [{ propertyId: 'start', text: START }, { propertyId: 'end', text: END }] },
        { id: 'a', title: 'Alpha', values: [{ propertyId: 'start', text: '' }, { propertyId: 'end', text: 'not-a-date' }] },
        { id: 'same', title: 'Same', values: [{ propertyId: 'start', text: START }, { propertyId: 'end', text: START }] },
        { id: 'done', status: 'done' },
        { id: 'draft', status: 'draft' },
        { id: 'cancelled', status: 'cancelled' },
        { id: 'blank', status: null },
        { id: 'note', kind: 'content' },
        { id: 'trash', lifecycle: 'trashed' },
        { id: 'other', owner: 'someone-else' },
        { id: 'meta', omitMeta: true },
        { id: 'verify', verificationFor: { kind: 'milestone' } },
        { id: 'loose', parentId: null, values: [{ propertyId: 'start', text: START }] },
      ],
    })
    const view = await controller.getView(signal())
    expect(snapshot).toHaveBeenCalledWith(SPACE, ME)
    expect(view.propertiesConfigured).toBe(true)
    expect(view.generatedAt).toBe(NOW.getTime())
    expect(view.tasks.map(task => task.id)).toEqual(['a', 'b', 'draft', 'loose', 'same'])
    expect(view.tasks[0]).toMatchObject({ title: 'Alpha', startText: null, endText: 'not-a-date' })
    expect(view.tasks[0]?.start).toBeUndefined()
    expect(view.tasks[1]).toMatchObject({ start: Date.parse(START), end: Date.parse(END), startText: START, endText: END })
    expect(view.tasks[3]).toMatchObject({ startText: START, endText: null })
    expect(view.tasks[3]?.start).toBeUndefined()
    expect(view.tasks[4]).toMatchObject({ startText: START, endText: START })
    expect(view.tasks[4]?.start).toBeUndefined()
  })

  it('orders equal titles by id and reads a task with no property schema', async () => {
    const { controller } = await fixture({
      tasks: [
        { id: 'z', title: 'Twin' },
        { id: 'y', title: 'Twin' },
        { id: 'orphan', title: 'Orphan', parentId: 'missing-db', omitPageMeta: true },
        { id: 'bare', title: 'Bare', parentId: null, bareMeta: true },
      ],
    })
    const view = await controller.getView(signal())
    expect(view.tasks.map(task => task.id)).toEqual(['bare', 'orphan', 'y', 'z'])
    expect(view.tasks.every(task => task.startText === null)).toBe(true)
  })

  it('skips a task whose owner is not a human member of the space', async () => {
    const agent = await fixture({ tasks: [{ id: 'task-1', principalKind: 'agent' }] })
    expect((await agent.controller.getView(signal())).tasks).toEqual([])
    const missing = await fixture({ principals: [] })
    expect((await missing.controller.getView(signal())).tasks).toEqual([])
  })

  it('prefers a page date property over the database column and accepts an account owner', async () => {
    const { controller } = await fixture({
      tasks: [{
        id: 'task-1', title: 'Owned', principalKind: 'account',
        values: [{ propertyId: 'start', text: '2026-11-12T17:00:00Z' }, { propertyId: 'end', text: END }],
      }],
      pageProperties: { 'task-1': [{ id: 'start', type: 'date' }, { id: 'end', type: 'date' }] },
      properties: [{ id: 'start', type: 'text' }, { id: 'end', type: 'text' }],
    })
    const view = await controller.getView(signal())
    expect(view.tasks[0]?.startText).toBe('2026-11-12T17:00:00Z')
    expect(view.tasks[0]?.start).toBe(Date.parse(START))
  })

  it('reports the property ids as unset when they are blank or the same', async () => {
    const blank = await fixture({ config: { blockStartPropertyId: '  ', blockEndPropertyId: 'end' } })
    expect((await blank.controller.getView(signal())).propertiesConfigured).toBe(false)
    const same = await fixture({ config: { blockStartPropertyId: 'start', blockEndPropertyId: ' start ' } })
    expect((await same.controller.getView(signal())).propertiesConfigured).toBe(false)
    expect((await same.controller.getView(signal())).tasks[0]).toMatchObject({ startText: null, endText: null })
  })

  it('draws a task from its standard Start to its due date and shows the Estimate without reading it as a time', async () => {
    const { controller } = await fixture({
      config: { blockStartPropertyId: '', blockEndPropertyId: '' },
      tasks: [
        { id: 'ranged', title: 'Ranged', dueAt: END, values: [
          { propertyId: 'std:task-start', text: START }, { propertyId: 'std:task-estimate', text: '3' }] },
        { id: 'backwards', title: 'Backwards', dueAt: START, values: [{ propertyId: 'std:task-start', text: END }] },
        { id: 'no-start', title: 'No start', dueAt: END, values: [{ propertyId: 'std:task-estimate', text: '0' }] },
        { id: 'bad-estimate', title: 'Bad estimate', values: [{ propertyId: 'std:task-estimate', text: 'many' }] },
      ],
    })
    const tasks = new Map((await controller.getView(signal())).tasks.map(task => [task.id, task]))
    expect(tasks.get('ranged')).toMatchObject({ start: Date.parse(START), end: Date.parse(END), estimate: 3, startText: null, endText: null })
    expect(tasks.get('backwards')?.start).toBeUndefined()
    expect(tasks.get('no-start')?.start).toBeUndefined()
    expect(tasks.get('no-start')?.estimate).toBeUndefined()
    expect(tasks.get('bad-estimate')?.estimate).toBeUndefined()
  })

  it('shows an empty role for a resident whose charter names none', async () => {
    const base = resident('roleless')
    const { role: _role, ...charter } = base.charter
    const { controller } = await fixture({ residents: [{ ...base, charter }] })
    expect((await controller.getView(signal())).lanes).toContainEqual(expect.objectContaining({ id: 'roleless', role: '' }))
  })

  it('hides a resident the member cannot read and sums today\'s cost', async () => {
    const { controller, ledger } = await fixture({
      residents: [
        resident('a', { budget: { dailyCostLimitUsd: 10, dailyTokenLimit: 20 } }),
        resident('archived', { state: 'archived' }),
        resident('away', { spaceId: 'other-space' }),
        resident('secret'),
        resident('none'),
      ],
      deniedPersona: ['secret'],
      ledger: { a: [{ cost: 1.5 }, {}], none: [] },
      threads: { a: [{ state: 'open', kind: 'work' }, { state: 'closed', kind: 'work' }, { state: 'open', kind: 'triage' }, { state: 'open', kind: 'main' }] },
      config: { ledgerReadLimit: 7 },
    })
    const view = await controller.getView(signal())
    expect(view.lanes.map(lane => lane.id)).toEqual(['a', 'none'])
    expect(view.lanes[0]).toMatchObject({
      name: 'Resident a', role: 'Analyst', openThreads: 1,
      budget: { limitUsd: 10, limitTokens: 20, spentUsd: 1.5 },
    })
    expect(view.lanes[0]).not.toHaveProperty('concurrencyLimit')
    expect(view.lanes[1]?.budget).toEqual({ spentUsd: 0 })
    const dayStart = new Date(NOW)
    dayStart.setHours(0, 0, 0, 0)
    expect(ledger).toHaveBeenCalledWith(ResidentId('a'), { since: dayStart, limit: 7 })
  })

  it('reads duty maxConcurrentThreads and ignores other plugins and invalid values', async () => {
    const { controller, ctx } = await fixture({ residents: [resident('a')] })
    function duty(_ctx: Context, _config: { readonly maxConcurrentThreads?: number } | string) {}
    function other(_ctx: Context, _config: { readonly maxConcurrentThreads?: number }) {}
    await ctx.plugin(other, { maxConcurrentThreads: 9 })
    await ctx.plugin(duty, { maxConcurrentThreads: 0 })
    await ctx.plugin(duty, 'nope')
    await ctx.plugin(duty, { maxConcurrentThreads: 1.5 })
    await ctx.plugin(duty, { maxConcurrentThreads: 3 })
    expect((await controller.getView(signal())).lanes[0]?.concurrencyLimit).toBe(3)
  })

  it('propagates a persona read that is not a Space refusal', async () => {
    const { controller } = await fixture({ residents: [resident('a')], brokenPersona: true })
    await expect(controller.getView(signal())).rejects.toThrow('registry offline')
  })

  it('uses current task and persona access after a delayed ledger read', async () => {
    const { controller, ledger, snapshot, assertPageAction } = await fixture({ residents: [resident('visible')] })
    const read = Promise.withResolvers<Awaited<ReturnType<typeof ledger>>>()
    ledger.mockReturnValueOnce(read.promise)
    const pending = controller.getView(signal())
    expect(ledger).toHaveBeenCalledTimes(1)
    const previous = snapshot()
    snapshot.mockReturnValue({ ...previous, pages: [], taskMeta: [] })
    assertPageAction.mockImplementation(() => { throw new SpaceStateError('page/forbidden', 'withdrawn') })
    read.resolve([])
    expect(await pending).toMatchObject({ tasks: [], lanes: [] })
  })

  it('stops when the caller aborts before or after the lanes are read', async () => {
    const early = new AbortController()
    early.abort()
    const { controller } = await fixture({ residents: [resident('a')] })
    await expect(controller.getView(early.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const controllerSignal = new AbortController()
    const pending = controller.getView(controllerSignal.signal)
    controllerSignal.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('placing a block', () => {
  it('writes the canonical start and then the end', async () => {
    const { controller, setProperty } = await fixture({
      tasks: [{ id: 'task-1', values: [{ propertyId: 'start', text: 'old-start' }, { propertyId: 'end', text: 'old-end' }] }],
    })
    await expect(controller.place(request({
      start: '2026-11-12T17:00:00Z', end: END, expectedStart: 'old-start', expectedEnd: 'old-end',
    }), signal())).resolves.toEqual({ pageId: 'task-1', start: START, end: END })
    expect(setProperty).toHaveBeenNthCalledWith(1, 'task-1', 'start', START, ME, 'old-start', null, expect.any(Function))
    expect(setProperty).toHaveBeenNthCalledWith(2, 'task-1', 'end', END, ME, 'old-end', null, expect.any(Function))
  })

  it('fails a missing or non-date property before writing', async () => {
    const missing = await fixture({ properties: [{ id: 'end', type: 'date' }] })
    await expect(missing.controller.place(request(), signal())).rejects.toMatchObject({
      code: 'planner/place-failed', details: { message: "property 'start' does not belong to this page" },
    })
    expect(missing.setProperty).not.toHaveBeenCalled()
    const typed = await fixture({ properties: [{ id: 'start', type: 'date' }, { id: 'end', type: 'text' }] })
    await expect(typed.controller.place(request(), signal())).rejects.toMatchObject({
      details: { message: "property 'end' is not a date" },
    })
    expect(typed.setProperty).not.toHaveBeenCalled()
    const pageDate = await fixture({
      pageProperties: { 'task-1': [{ id: 'start', type: 'date' }, { id: 'end', type: 'date' }] },
      properties: [{ id: 'start', type: 'text' }, { id: 'end', type: 'text' }],
    })
    await expect(pageDate.controller.place(request(), signal())).resolves.toMatchObject({ pageId: 'task-1' })
    const pageText = await fixture({
      pageProperties: { 'task-1': [{ id: 'start', type: 'text' }] },
      properties: [{ id: 'start', type: 'date' }, { id: 'end', type: 'date' }],
    })
    await expect(pageText.controller.place(request(), signal())).rejects.toMatchObject({
      details: { message: "property 'start' is not a date" },
    })
    const root = await fixture({ tasks: [{ id: 'task-1', parentId: null }], pageProperties: { 'task-1': [{ id: 'start', type: 'date' }, { id: 'end', type: 'date' }] } })
    await expect(root.controller.place(request(), signal())).resolves.toMatchObject({ pageId: 'task-1' })
    const orphan = await fixture({ tasks: [{ id: 'task-1', parentId: 'missing-db', omitPageMeta: true }] })
    await expect(orphan.controller.place(request(), signal())).rejects.toMatchObject({ code: 'planner/place-failed' })
    const bare = await fixture({ tasks: [{ id: 'task-1', parentId: null, bareMeta: true }] })
    await expect(bare.controller.place(request(), signal())).rejects.toMatchObject({ code: 'planner/place-failed' })
  })

  it('fails an empty or duplicate property id before writing', async () => {
    const start = await fixture({ config: { blockStartPropertyId: ' ', blockEndPropertyId: 'end' } })
    await expect(start.controller.place(request(), signal())).rejects.toMatchObject({ code: 'planner/place-failed' })
    const end = await fixture({ config: { blockStartPropertyId: 'start', blockEndPropertyId: '' } })
    await expect(end.controller.place(request(), signal())).rejects.toMatchObject({
      details: { message: "property '' does not belong to this page" },
    })
    const same = await fixture({ config: { blockStartPropertyId: 'start', blockEndPropertyId: 'start' } })
    await expect(same.controller.place(request(), signal())).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'properties' } })
    expect(same.setProperty).not.toHaveBeenCalled()
  })

  it('rejects a request that is not a forward instant on an eligible task', async () => {
    const { controller, setProperty } = await fixture()
    await expect(controller.place(request({ pageId: '  ' }), signal())).rejects.toMatchObject({ details: { reason: 'task' } })
    await expect(controller.place(request({ start: 'tomorrow' }), signal())).rejects.toMatchObject({ details: { reason: 'instant' } })
    await expect(controller.place(request({ end: '2026-02-31T00:00:00.000Z' }), signal())).rejects.toMatchObject({ details: { reason: 'instant' } })
    await expect(controller.place(request({ end: START }), signal())).rejects.toMatchObject({ details: { reason: 'order' } })
    await expect(controller.place(request({ pageId: 'missing' }), signal())).rejects.toMatchObject({ details: { reason: 'task' } })
    const done = await fixture({ tasks: [{ id: 'task-1', status: 'done' }] })
    await expect(done.controller.place(request(), signal())).rejects.toMatchObject({ details: { reason: 'task' } })
    expect(setProperty).not.toHaveBeenCalled()
  })

  it('shows a Space refusal and a confirmation pause, and lets other failures escape', async () => {
    const refused = await fixture({
      setProperty: () => Promise.reject(new SpaceStateError('page/revision-conflict', 'property value changed; refresh before saving')),
    })
    await expect(refused.controller.place(request(), signal())).rejects.toMatchObject({
      code: 'planner/place-failed', details: { message: 'property value changed; refresh before saving' },
    })
    const paused = await fixture({
      setProperty: () => Promise.resolve({ stored: false, previewId: 'preview-1' }),
    })
    await expect(paused.controller.place(request(), signal())).rejects.toMatchObject({
      code: 'planner/not-stored', details: { previewId: 'preview-1' },
    })
    expect(paused.setProperty).toHaveBeenCalledTimes(1)
    const second = await fixture({
      setProperty: (pageId, propertyId) => {
        void pageId
        return propertyId === 'end'
          ? Promise.resolve({ stored: false, previewId: 'preview-2' })
          : Promise.resolve({ stored: true, previewId: null })
      },
    })
    await expect(second.controller.place(request(), signal())).rejects.toMatchObject({ details: { previewId: 'preview-2' } })
    const offline = await fixture({ setProperty: () => Promise.reject(new Error('registry offline')) })
    await expect(offline.controller.place(request(), signal())).rejects.toThrow('registry offline')
    const odd = await fixture({ setProperty: vi.fn().mockRejectedValue('boom') })
    await expect(odd.controller.place(request(), signal())).rejects.toBe('boom')
  })

  it('refuses a queued start when the exact verified member changes', async () => {
    const queued = Promise.withResolvers<undefined>()
    const write = vi.fn(() => Promise.resolve({ stored: true, previewId: null }))
    const { controller, setProperty } = await fixture({ queuedWrite: queued.promise, setProperty: write })
    const pending = controller.place(request(), signal())
    expect(setProperty).toHaveBeenCalledTimes(1)
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: 'other' } as never)
    queued.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'planner/unauthenticated' })
    expect(write).not.toHaveBeenCalled()
  })

  it('refuses a queued start after the task leaves the member’s authorized snapshot', async () => {
    const queued = Promise.withResolvers<undefined>()
    const write = vi.fn(() => Promise.resolve({ stored: true, previewId: null }))
    const { controller, snapshot } = await fixture({ queuedWrite: queued.promise, setProperty: write })
    const pending = controller.place(request(), signal())
    const previous = snapshot()
    snapshot.mockReturnValue({ ...previous, pages: [], taskMeta: [] })
    queued.resolve(undefined)
    await expect(pending).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'task' } })
    expect(write).not.toHaveBeenCalled()
  })

  it('does not write the end when the caller aborts after the start', async () => {
    const controllerSignal = new AbortController()
    const { controller, setProperty } = await fixture({
      setProperty: () => {
        controllerSignal.abort()
        return Promise.resolve({ stored: true, previewId: null })
      },
    })
    await expect(controller.place(request(), controllerSignal.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(setProperty).toHaveBeenCalledTimes(1)
  })
})

describe('planner time blocks', () => {
  it('lets the member schedule their unassigned Inbox capture while excluding other unassigned work', async () => {
    const { controller, setProperty } = await fixture({
      config: { blockStartPropertyId: '', blockEndPropertyId: '' },
      projects: [{ projectId: 'inbox-project', purpose: 'inbox' }, { projectId: 'ordinary-project' }],
      tasks: [
        { id: 'capture', createdBy: ME, primaryProjectId: 'inbox-project', owner: null },
        { id: 'another-member', createdBy: 'someone-else', primaryProjectId: 'inbox-project', owner: null },
        { id: 'assigned-away', createdBy: ME, primaryProjectId: 'inbox-project', owner: 'someone-else' },
        { id: 'agent-work', createdBy: ME, primaryProjectId: 'inbox-project', owner: null, assigneeAgentId: 'agent' },
        { id: 'ordinary-task', createdBy: ME, primaryProjectId: 'ordinary-project', owner: null },
      ],
    })
    expect((await controller.getView(signal())).tasks.map(task => task.id)).toEqual(['capture'])
    for (const pageId of ['another-member', 'assigned-away', 'agent-work', 'ordinary-task']) {
      await expect(controller.place(request({ pageId }), signal())).rejects.toMatchObject({ details: { reason: 'task' } })
    }
    await controller.place(request({ pageId: 'capture' }), signal())
    expect(await controller.listBlocks(signal())).toMatchObject([{ taskId: 'capture', start: START, end: END }])
    expect(setProperty).not.toHaveBeenCalled()
  })

  it('schedules one durable personal task block by default and rejects stale competing placement', async () => {
    const media = new MemoryStorageMedia()
    const config = { blockStartPropertyId: '', blockEndPropertyId: '' }
    const first = await fixture({ config }, media)
    expect(await first.controller.getView(signal())).toMatchObject({ personalTaskBlocks: true, propertiesConfigured: false })
    const input = request()
    const outcomes = await Promise.allSettled([
      first.controller.place(input, signal()),
      first.controller.place(request({ end: '2026-11-12T19:00:00.000Z' }), signal()),
      first.controller.place(input, signal()),
    ])
    expect(outcomes).toMatchObject([
      { status: 'fulfilled' },
      { status: 'rejected', reason: { details: { reason: 'stale-placement' } } },
      { status: 'fulfilled' },
    ])
    expect(first.setProperty).not.toHaveBeenCalled()
    const [block] = await first.controller.listBlocks(signal())
    expect(block).toMatchObject({ taskId: 'task-1', start: START, end: END, kind: 'task' })
    await first.ctx.fiber.dispose()
    const reopened = await fixture({ config }, media)
    expect(await reopened.controller.listBlocks(signal())).toEqual([block])
    await reopened.ctx.fiber.dispose()
    const noAccess = await fixture({ config, tasks: [{ id: 'task-1', owner: 'someone-else' }] }, media)
    expect(await noAccess.controller.listBlocks(signal())).toEqual([])
    await expect(noAccess.controller.updateBlock({ id: block!.id, expectedRevision: block!.revision, title: 'Blocked' }, signal())).rejects.toMatchObject({ details: { reason: 'task' } })
    await expect(noAccess.controller.createBlock({ taskId: 'missing', title: 'Blocked', kind: 'task', start: START, end: END }, signal()))
      .rejects.toMatchObject({ details: { reason: 'task' } })
  })

  it('creates, lists, updates, and deletes member-scoped time blocks', async () => {
    const { controller, blocks } = await fixture()
    expect(await controller.listBlocks(signal())).toEqual([])

    const created = await controller.createBlock({
      title: 'Deep work',
      kind: 'focus',
      start: '2026-04-20T09:00:00Z',
      end: '2026-04-20T11:00:00Z',
    }, signal())
    expect(created).toMatchObject({
      title: 'Deep work',
      kind: 'focus',
      start: '2026-04-20T09:00:00.000Z',
      end: '2026-04-20T11:00:00.000Z',
    })

    const proposal = {
      id: PlannerBlockId('f1babc97-cf16-4934-80bc-9d61cf3610e1'),
      title: 'Review spec',
      kind: 'proposal' as const,
      start: '2026-04-20T08:00:00.000Z',
      end: '2026-04-20T08:30:00.000Z',
      taskId: 'task-1',
      proposedBy: 'native-agent',
      spaceId: SPACE,
      principalId: ME,
      revision: 1,
    }
    await blocks.table('blocks').put(proposal.id, proposal)
    expect((await controller.listBlocks(signal())).map(b => b.id)).toEqual([proposal.id, created.id])

    const promoted = await controller.updateBlock({
      id: proposal.id,
      expectedRevision: 1,
      kind: 'task',
      end: '2026-04-20T09:00:00Z',
    }, signal())
    expect(promoted).toMatchObject({ id: proposal.id, kind: 'task', end: '2026-04-20T09:00:00.000Z', revision: 2 })
    await expect(controller.updateBlock({ id: proposal.id, expectedRevision: 1, title: 'Overwrite' }, signal()))
      .rejects.toMatchObject({ code: 'planner/block-conflict', details: { current: promoted } })
    expect((await controller.listBlocks(signal())).find(block => block.id === proposal.id)).toMatchObject({ title: 'Review spec' })

    const removed = await controller.deleteBlock({ id: created.id }, signal())
    expect(removed).toEqual({ id: created.id })
    expect((await controller.listBlocks(signal())).map(b => b.id)).toEqual([proposal.id])
  })

  it('retains committed blocks on reopen and hides them from other principals and Spaces', async () => {
    const media = new MemoryStorageMedia()
    const first = await fixture({}, media)
    const stored = await first.controller.createBlock({ title: 'Deep work', kind: 'focus', start: START, end: END }, signal())
    await first.ctx.fiber.dispose()
    const reopened = await fixture({}, media)
    expect(await reopened.controller.listBlocks(signal())).toEqual([stored])

    const other = { kind: 'space-member' as const, spaceId: SPACE, principalId: 'other' }
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ ...other, principalId: 'other' } as never)
    expect(await reopened.controller.listBlocks(signal())).toEqual([])
    await expect(reopened.controller.deleteBlock({ id: stored.id }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request' })

    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ ...other, spaceId: 'other-space', principalId: ME } as never)
    await expect(reopened.controller.updateBlock({ id: stored.id, expectedRevision: 1, title: 'Changed' }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request' })
  })

  it('rejects invalid block inputs and unknown block ids', async () => {
    const { controller } = await fixture()
    await expect(controller.createBlock({
      title: '   ',
      kind: 'focus',
      start: '2026-04-20T09:00:00Z',
      end: '2026-04-20T10:00:00Z',
    }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'title' } })
    await expect(controller.createBlock({
      title: 'Inverted',
      kind: 'event',
      start: '2026-04-20T10:00:00Z',
      end: '2026-04-20T09:00:00Z',
    }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'order' } })
    await expect(controller.updateBlock({ id: PlannerBlockId('missing'), expectedRevision: 1, title: 'X' }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'block' } })
    await expect(controller.deleteBlock({ id: PlannerBlockId('missing') }, signal())).rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason: 'block' } })
  })
})

describe('time block refusals', () => {
  const draft = { title: 'Deep work', kind: 'focus' as const, start: START, end: END }

  it.each([
    ['a title that is not text', { title: 7 as never }, 'title'],
    ['an unknown kind', { kind: 'meeting' as never }, 'kind'],
    ['an unreadable start', { start: 'soon' }, 'instant'],
    ['an unreadable end', { end: 'later' }, 'instant'],
    ['a blank task link', { taskId: '  ' }, 'task'],
  ])('refuses to create a block with %s', async (_label, patch, reason) => {
    const { controller } = await fixture()
    await expect(controller.createBlock({ ...draft, ...patch }, signal()))
      .rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason } })
    expect(await controller.listBlocks(signal())).toEqual([])
  })

  it.each([
    ['a blank title', { title: ' ' }, 'title'],
    ['an unknown kind', { kind: 'meeting' as never }, 'kind'],
    ['an unreadable start', { start: 'soon' }, 'instant'],
    ['an unreadable end', { end: 'later' }, 'instant'],
    ['an inverted range', { end: START }, 'order'],
  ])('refuses an update with %s and keeps the stored block', async (_label, patch, reason) => {
    const { controller } = await fixture()
    const created = await controller.createBlock(draft, signal())
    await expect(controller.updateBlock({ id: created.id, expectedRevision: 1, ...patch }, signal()))
      .rejects.toMatchObject({ code: 'planner/invalid-request', details: { reason } })
    expect(await controller.listBlocks(signal())).toEqual([created])
  })

  it('moves a linked block, but keeps a personal task placement a task block', async () => {
    const { controller } = await fixture({ config: { blockStartPropertyId: '', blockEndPropertyId: '' } })
    await controller.place(request(), signal())
    const [placed] = await controller.listBlocks(signal())
    await expect(controller.updateBlock({ id: placed!.id, expectedRevision: placed!.revision, kind: 'focus' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'kind' } })
    const later = '2026-11-12T19:00:00.000Z'
    await expect(controller.updateBlock({ id: placed!.id, expectedRevision: placed!.revision, start: END, end: later }, signal()))
      .resolves.toMatchObject({ start: END, end: later, revision: placed!.revision + 1 })
  })

  it('refuses a write when the signed-in member changes before the transaction runs', async () => {
    const { controller, blocks } = await fixture()
    vi.mocked(peerAuth.verifiedSpaceMember)
      .mockReturnValueOnce({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
      .mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: 'other' } as never)
    await expect(controller.createBlock(draft, signal())).rejects.toMatchObject({ code: 'planner/unauthenticated' })
    expect([...blocks.table('blocks').entries()]).toEqual([])
  })
})

describe('block order', () => {
  it('orders blocks that start together by id', async () => {
    const { controller } = await fixture()
    const draft = { title: 'Deep work', kind: 'focus' as const, start: START, end: END }
    const ids = [(await controller.createBlock(draft, signal())).id, (await controller.createBlock(draft, signal())).id,
      (await controller.createBlock(draft, signal())).id]
    expect((await controller.listBlocks(signal())).map(block => block.id)).toEqual(ids.toSorted((a, b) => a.localeCompare(b)))
  })
})

describe('agent names', () => {
  it('names the agent that proposed a linked block and the agent that owns a task', async () => {
    const { controller, blocks } = await fixture({
      agents: [{ id: 'native-agent', name: 'Researcher' }],
      directoryAgents: [{ id: 'agent-owner', name: 'Scheduler' }],
      tasks: [{ id: 'task-1' }, { id: 'task-2', owner: 'agent-owner' }],
    })
    const id = PlannerBlockId('f1babc97-cf16-4934-80bc-9d61cf3610e1')
    await blocks.table('blocks').put(id, {
      id, title: 'Review', kind: 'proposal', start: START, end: END, taskId: 'task-1', proposedBy: 'native-agent',
      spaceId: SPACE, principalId: ME, revision: 1,
    })
    expect(await controller.listBlocks(signal())).toMatchObject([{ id, proposedByName: 'Researcher' }])
    await expect(controller.getTask('task-2', signal())).resolves.toMatchObject({ ownerName: 'Scheduler', ownerKind: 'agent' })
  })
})

describe('stored blocks', () => {
  it('reads a block saved before revisions existed as revision 1', () => {
    const stored = { id: 'f1babc97-cf16-4934-80bc-9d61cf3610e1', spaceId: 's', principalId: 'p', title: 'Old', kind: 'focus',
      start: '2026-04-20T08:00:00.000Z', end: '2026-04-20T08:30:00.000Z' }
    expect(plannerBlockDomain.tables.blocks.valueSchema.parse(stored)).toMatchObject({ ...stored, revision: 1 })
  })
})

describe('plugin', () => {
  it('mounts the planner beside home and inbox and defaults the property ids to empty', async () => {
    vi.useRealTimers()
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('spaceRegistry', { snapshot: () => ({ pages: [], taskMeta: [], principals: [], propertyValues: [], pageMeta: [], databases: [] }), assertPageAction() {}, [setAuthorizedSpaceProperty]: () => Promise.resolve({ stored: true, previewId: null }) } as never)
    ctx.provide('verifiedSpaceMember', () => undefined)
    ctx.provide('residents', { list: () => [], threads: () => [] } as never)
    ctx.provide('humanInbox', { list: () => ({ items: [], total: 0 }) } as never)
    ctx.provide('duties', { ledger: () => Promise.resolve([]), isPaused: () => false } as never)
    ctx.provide('agents', { get: () => undefined } as never)
    expect(plugin.Config({})).toMatchObject({
      planner: { blockStartPropertyId: '', blockEndPropertyId: '' },
      home: { ledgerReadLimit: 1000 },
    })
    await mountMemoryStorageDomain(ctx)
    await plugin.apply(ctx, plugin.Config({}))
    await vi.waitFor(() => {
      expect([...ctx.registry.values()].map(runtime => runtime.name)).toEqual(expect.arrayContaining(['HomeController', 'InboxController', 'PlannerController']))
    })
  })
})

describe('due dates and milestones', () => {
  const DUE = '2026-11-20T12:00:00.000Z'
  const LATER = '2026-11-25T12:00:00.000Z'
  const counts = (total: number, completed: number) => ({
    total, completed, needsAttention: 0, inProgress: 0, notStarted: total - completed, cancelled: 0,
  })
  const planned = {
    tasks: [
      { id: 'mine', title: 'Mine', dueAt: DUE, primaryProjectId: 'launch' },
      { id: 'theirs', title: 'Theirs', dueAt: '2026-11-25T12:00:00Z', owner: 'peer', status: 'done', primaryProjectId: 'launch' },
      { id: 'captured', title: 'Captured', dueAt: DUE, owner: null, primaryProjectId: 'inbox' },
      { id: 'dropped', dueAt: DUE, status: 'cancelled' },
      { id: 'draft', dueAt: DUE, status: 'draft' },
      { id: 'blank', dueAt: DUE, status: null },
      { id: 'trashed', dueAt: DUE, lifecycle: 'trashed' },
      { id: 'verify', dueAt: DUE, verificationFor: { kind: 'milestone' } },
      { id: 'garbled', dueAt: 'someday' },
      { id: 'undated' },
    ],
    projects: [
      { projectId: 'inbox', purpose: 'inbox' as const, title: 'Inbox', milestones: [] },
      { projectId: 'launch', title: 'Launch', milestones: [
        { id: 'beta', title: 'Beta', acceptedAt: null, taskIds: ['mine', 'theirs', 'unreadable'], taskCounts: counts(3, 1), state: 'in_progress' },
        { id: 'alpha', title: 'Alpha', acceptedAt: '2026-11-10T08:00:00.000Z', taskIds: ['mine'], taskCounts: counts(1, 1), state: 'accepted' },
        { id: 'open', title: 'Undated', acceptedAt: null, taskIds: ['undated', 'garbled'], taskCounts: counts(2, 0), state: 'not_started' },
      ] },
    ],
    principals: [{ id: ME, kind: 'local-user', displayName: 'Morgan' }, { id: 'peer', kind: 'account', displayName: 'Peer' }],
  }

  it('lists every readable dated task with its project and owner', async () => {
    const { controller } = await fixture(planned)
    const view = await controller.getView(signal())
    expect(view.dueTasks).toEqual([
      { id: 'captured', title: 'Captured', due: DUE, status: 'queued', spaceId: SPACE },
      { id: 'draft', title: 'draft', due: DUE, status: 'draft', spaceId: SPACE, ownerName: 'Morgan', ownerKind: 'person' },
      { id: 'mine', title: 'Mine', due: DUE, status: 'queued', spaceId: SPACE, projectTitle: 'Launch', projectId: 'launch', ownerName: 'Morgan', ownerKind: 'person' },
      { id: 'theirs', title: 'Theirs', due: LATER, status: 'done', spaceId: SPACE, projectTitle: 'Launch', projectId: 'launch', ownerName: 'Peer', ownerKind: 'person' },
    ])
  })

  it('shows an unassigned draft with a due date on the calendar', async () => {
    const { controller } = await fixture({ tasks: [{ id: 'unassigned', title: 'Unassigned', dueAt: DUE, status: 'draft', owner: null }] })
    expect((await controller.getView(signal())).dueTasks).toEqual([
      { id: 'unassigned', title: 'Unassigned', due: DUE, status: 'draft', spaceId: SPACE },
    ])
  })

  it('dates a milestone by acceptance, else by its latest linked due date, and omits an undated one', async () => {
    const { controller } = await fixture(planned)
    const view = await controller.getView(signal())
    expect(view.milestones).toEqual([
      { id: 'alpha', projectId: 'launch', projectTitle: 'Launch', title: 'Alpha', date: '2026-11-10T08:00:00.000Z', basis: 'accepted',
        total: 1, completed: 1, tasks: [{ id: 'mine', title: 'Mine' }] },
      { id: 'beta', projectId: 'launch', projectTitle: 'Launch', title: 'Beta', date: LATER, basis: 'due',
        total: 3, completed: 1, tasks: [{ id: 'mine', title: 'Mine' }, { id: 'theirs', title: 'Theirs' }] },
    ])
  })

  it('reads one task for a preview, including a finished one without a due date', async () => {
    const { controller } = await fixture({ ...planned, tasks: [...planned.tasks, { id: 'old', title: 'Old', status: 'done' }] })
    await expect(controller.getTask('theirs', signal())).resolves.toEqual({
      id: 'theirs', title: 'Theirs', due: LATER, status: 'done', spaceId: SPACE, projectTitle: 'Launch', projectId: 'launch', ownerName: 'Peer',
      ownerKind: 'person',
    })
    await expect(controller.getTask('old', signal())).resolves.toEqual({
      id: 'old', title: 'Old', status: 'done', spaceId: SPACE, ownerName: 'Morgan', ownerKind: 'person',
    })
  })

  it.each(['trashed', 'blank', 'missing'])('refuses a preview of the %s page', async (id) => {
    const { controller } = await fixture(planned)
    await expect(controller.getTask(id, signal())).rejects.toMatchObject({ code: 'planner/not-found' })
  })

  it('requires a signed-in member for a preview', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller } = await fixture(planned)
    await expect(controller.getTask('mine', signal())).rejects.toMatchObject({ code: 'planner/unauthenticated' })
  })
})

describe('calendar ordering', () => {
  const DUE = '2026-11-20T12:00:00.000Z'
  const counted = { total: 1, completed: 0 }
  const milestone = (id: string, title: string) => ({ id, title, acceptedAt: DUE, taskIds: [], taskCounts: counted })

  it('orders same-instant due tasks and milestones by title, then id', async () => {
    const { controller } = await fixture({
      tasks: [{ id: 'z', title: 'Same', dueAt: DUE }, { id: 'a', title: 'Same', dueAt: DUE }, { id: 'm', title: 'Earlier title', dueAt: DUE }],
      projects: [{ projectId: 'launch', milestones: [milestone('z', 'Same'), milestone('a', 'Same'), milestone('m', 'Earlier title')] }],
    })
    const view = await controller.getView(signal())
    expect(view.dueTasks.map(task => task.id)).toEqual(['m', 'a', 'z'])
    expect(view.milestones.map(row => row.id)).toEqual(['m', 'a', 'z'])
  })
})
