/** Viewer checks, document writes, and read-only card aggregates. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import * as plugin from '../src/index.ts'
import { Config, DashboardsController, type DashboardsConfig } from '../src/dashboards/controller.ts'
import { GoalsController } from '../src/goals/controller.ts'
import { DASHBOARD_MEDIA_TYPE } from '../src/dashboards/document.ts'
import type { DashboardCard } from '../src/dashboards/document.ts'
import type { DashboardCardView } from '../src/dashboards/types.ts'
import { hostNode } from './support.host.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

const signal = (): AbortSignal => new AbortController().signal
const at = '2026-01-02T03:04:05.006Z'

function named(name: string, code?: string): Error {
  const error = new Error(code ?? name)
  error.name = name
  if (code !== undefined) Object.assign(error, { code })
  return error
}

class Ledger {
  readonly pages: {
    id: string
    spaceId: string
    title: string
    kind: string
    mediaType: string
    lifecycle: string
    headRevisionId: string
    status: string | null
    assigneeAgentId: string | null
    text: string | null
    parentId: string | null
    aclMode: 'inherit' | 'restrict'
    audience: 'private' | 'space' | 'team'
    actorId?: string
  }[] = []

  readonly members: { spaceId: string; principalId: string; status: string }[] = []
  readonly principals = new Map<string, { kind: string; displayName?: string }>()
  /** Agent-directory entries; the real registry lists only those whose anchor page the viewer can read. */
  readonly agentDirectory: { spaceId: string; id: string; name: string; pageId: string }[] = []
  readonly denial = new Map<string, unknown>()
  readonly passes = new Map<string, number>()
  createError: unknown
  seq = 0

  listPages(spaceId: string) {
    return this.pages.filter(page => page.spaceId === spaceId)
  }

  getPage(id: string) {
    return this.pages.find(page => page.id === id)
  }

  getSpace() {
    return { settings: { memberCanReadInherited: true } }
  }

  pageAudience(id: string) {
    return this.getPage(id)?.audience ?? 'space'
  }

  async setAudience(id: string, audience: 'private' | 'space', _actor: string, authorize: () => void) {
    authorize()
    const page = this.getPage(id)
    if (page === undefined) throw named('SpaceStateError', 'page/not-found')
    page.audience = audience
  }

  listRevisions(pageId: string) {
    const page = this.getPage(pageId)
    return page === undefined ? [] : [{ id: page.headRevisionId, text: page.text }]
  }

  listMembers(spaceId: string) {
    return this.members.filter(member => member.spaceId === spaceId)
  }

  getPrincipal(id: string) {
    return this.principals.get(id)
  }

  directoryAgents(spaceId: string, viewerPrincipalId: string) {
    return this.agentDirectory.filter(agent => agent.spaceId === spaceId
      && !this.denial.has(`${agent.pageId}:read`) && this.members.some(member => member.principalId === viewerPrincipalId))
  }

  assertPageAction(pageId: string, _actorId: string, action: 'read' | 'write' | 'share'): void {
    const key = `${pageId}:${action}`
    if (!this.denial.has(key)) return
    const left = this.passes.get(key) ?? 0
    if (left > 0) {
      this.passes.set(key, left - 1)
      return
    }
    throw this.denial.get(key)
  }

  async createPage(input: {
    spaceId: string
    title: string
    kind: string
    mediaType: string
    text?: string | null
    parentId?: string | null
    actorId?: string
    audience?: 'private'
  }) {
    if (this.createError !== undefined) throw this.createError
    const page = this.add({
      spaceId: input.spaceId, title: input.title, kind: input.kind, mediaType: input.mediaType,
      text: input.text ?? null, parentId: input.parentId ?? null, audience: input.audience ?? 'space',
      ...input.actorId === undefined ? {} : { actorId: input.actorId },
    })
    return { page }
  }

  async appendRevision(pageId: string, expectedHeadId: string, body: { text?: string | null }, options: {
    mediaType?: string
    preconditions?: { authorize?: () => void }
  }) {
    options.preconditions?.authorize?.()
    const page = this.getPage(pageId)
    if (page === undefined) throw named('SpaceStateError', 'page/not-found')
    if (page.headRevisionId !== expectedHeadId) throw named('SpaceRevisionConflictError')
    page.headRevisionId = `rev-${String(this.seq++)}`
    page.text = body.text ?? null
    if (options.mediaType !== undefined) page.mediaType = options.mediaType
    return { id: page.headRevisionId }
  }

  trashPage(id: string, preconditions: { authorize: () => void }) {
    return this.move(id, 'trashed', preconditions)
  }

  untrashPage(id: string, preconditions: { authorize: () => void }) {
    return this.move(id, 'active', preconditions)
  }

  private async move(id: string, lifecycle: string, preconditions: { authorize: () => void }) {
    preconditions.authorize()
    const page = this.getPage(id)!
    page.lifecycle = lifecycle
    return page
  }

  add(patch: Partial<Ledger['pages'][number]> & { spaceId?: string; title?: string }): Ledger['pages'][number] {
    const page = {
      id: patch.id ?? `page-${String(this.seq++)}`,
      spaceId: patch.spaceId ?? 'space',
      title: patch.title ?? 'Page',
      kind: patch.kind ?? 'content',
      mediaType: patch.mediaType ?? 'text/plain',
      lifecycle: patch.lifecycle ?? 'active',
      headRevisionId: patch.headRevisionId ?? `rev-${String(this.seq++)}`,
      status: patch.status ?? null,
      assigneeAgentId: patch.assigneeAgentId ?? null,
      text: patch.text ?? null,
      parentId: patch.parentId ?? null,
      aclMode: patch.aclMode ?? 'inherit', audience: patch.audience ?? 'space',
      ...patch.actorId === undefined ? {} : { actorId: patch.actorId },
    }
    this.pages.push(page)
    return page
  }
}

function fixture(options: {
  invocation?: boolean
  member?: { spaceId: string; principalId: string } | null
  kind?: string | undefined
  active?: boolean | undefined
  objectivesSpaceId?: string
  config?: Partial<DashboardsConfig>
} = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const ledger = new Ledger()
  ledger.members.push({
    spaceId: 'space', principalId: options.member?.principalId ?? 'human', status: options.active === false ? 'removed' : 'active',
  })
  ledger.principals.set(options.member?.principalId ?? 'human', { kind: options.kind ?? 'local-user', displayName: 'Ada' })
  const services = {
    tree: vi.fn(() => [] as { objective: { id: string; title: string }; progress: number; children: never[] }[]),
    get: vi.fn((_id: string) => undefined as { charter: { personaPage: { spaceId: string; pageId: string } } } | undefined),
    residents: vi.fn(() => [] as object[]),
    member: vi.fn(() => options.member === null ? undefined : options.member ?? { spaceId: 'space', principalId: 'human' }),
  }
  ctx.root.accessor('invocation', { get: () => options.invocation === false ? undefined : { peer: {} } })
  ctx.provide('spaceRegistry', ledger as never)
  ctx.provide('verifiedSpaceMember', services.member as never)
  ctx.provide('objectives', { tree: services.tree } as never)
  ctx.provide('residents', { get: services.get, list: services.residents } as never)
  const controller = new DashboardsController(ctx, {
    ...Config(options.config ?? {}),
    spaceId: options.objectivesSpaceId ?? 'space',
  })
  return { ctx, ledger, controller, services }
}

function board(ledger: Ledger, cards: readonly DashboardCard[], patch: Partial<Ledger['pages'][number]> = {}) {
  return ledger.add({
    title: 'Board', kind: 'content', mediaType: DASHBOARD_MEDIA_TYPE, text: JSON.stringify({ cards }), ...patch,
  })
}

describe('dashboard Host adapter', () => {
  it.each([{ invocation: false }, { member: null }] as const)('requires a verified invocation: %j', async (options) => {
    const { controller, services } = fixture(options)
    await expect(controller.list(signal())).rejects.toMatchObject({ code: 'dashboard/unauthenticated' })
    expect(services.tree).not.toHaveBeenCalled()
  })

  it.each([
    { active: false, kind: 'local-user', reason: 'inactive-member' },
    { kind: 'automation', reason: 'principal-kind' },
    { kind: 'missing', reason: 'principal-kind' },
  ])('rejects $reason', async (options) => {
    const { controller, ledger } = fixture({ kind: options.kind === 'missing' ? 'local-user' : options.kind, active: options.active })
    if (options.kind === 'missing') ledger.principals.clear()
    await expect(controller.get({ pageId: 'page' }, signal())).rejects.toMatchObject({
      code: 'dashboard/forbidden', details: { reason: options.reason },
    })
  })

  it('lets an account or agent member read and rechecks membership on the next call', async () => {
    for (const kind of ['account', 'agent'] as const) {
      const { controller, ledger, services } = fixture({ kind })
      board(ledger, [])
      await expect(controller.list(signal())).resolves.toHaveLength(1)
      services.member.mockReturnValue(undefined)
      await expect(controller.list(signal())).rejects.toMatchObject({ code: 'dashboard/unauthenticated' })
    }
  })

  it('lists only readable active dashboards in the caller space', async () => {
    const { controller, ledger } = fixture()
    const visible = board(ledger, [], { title: 'Visible' })
    board(ledger, [], { title: 'Hidden' })
    ledger.denial.set(`${ledger.pages[1]!.id}:read`, named('SpaceStateError', 'page/forbidden'))
    board(ledger, [], { lifecycle: 'trashed', title: 'Old' })
    ledger.add({ title: 'Note', kind: 'content', mediaType: 'text/plain' })
    ledger.add({ title: 'Foreign', spaceId: 'other', mediaType: DASHBOARD_MEDIA_TYPE })
    const rows = await controller.list(signal())
    expect(rows).toEqual([{ id: visible.id, title: 'Visible', headRevisionId: visible.headRevisionId, shared: true, cardKinds: [] }])
  })

  it('names a directory-agent assignee only for a reader of its anchor page', async () => {
    const { controller, ledger } = fixture()
    const anchor = ledger.add({ title: 'Anchor', kind: 'content' })
    const secret = ledger.add({ title: 'Secret', kind: 'content' })
    ledger.denial.set(`${secret.id}:read`, named('SpaceStateError', 'page/not-found'))
    ledger.agentDirectory.push(
      { spaceId: 'space', id: 'resident', name: 'Scout', pageId: anchor.id },
      { spaceId: 'space', id: 'hidden-resident', name: 'Hidden', pageId: secret.id },
    )
    ledger.add({ title: 'Listed', kind: 'task', status: 'queued', assigneeAgentId: 'resident' })
    ledger.add({ title: 'Unlisted', kind: 'task', status: 'queued', assigneeAgentId: 'hidden-resident' })
    const page = board(ledger, [{ kind: 'workload', id: 'load', title: 'Load' }])
    const view = await controller.get({ pageId: page.id }, signal())
    expect(view.cards[0]).toMatchObject({
      lanes: [
        { id: 'human', name: 'Ada', open: 0 },
        { id: 'resident', name: 'Scout', open: 1 },
        { id: 'hidden-resident', name: 'hidden-resident', open: 1 },
      ],
    })
    expect(JSON.stringify(view)).not.toContain('"Hidden"')
  })

  it('projects cards the caller can read and drops hidden titles', async () => {
    const { controller, ledger, services } = fixture()
    const shown = ledger.add({ title: 'Shown', kind: 'content' })
    const secret = ledger.add({ title: 'Secret', kind: 'content' })
    const other = ledger.add({ title: 'Other', kind: 'content', spaceId: 'other' })
    const trashed = ledger.add({ title: 'Trashed', kind: 'content', lifecycle: 'trashed' })
    ledger.denial.set(`${secret.id}:read`, named('SpaceStateError', 'page/not-found'))
    const blockedPersona = ledger.add({ title: 'Blocked persona', kind: 'content' })
    ledger.denial.set(`${blockedPersona.id}:read`, named('SpaceStateError', 'forbidden'))
    ledger.add({ title: 'Run', kind: 'task', status: 'running', assigneeAgentId: 'human' })
    ledger.add({ title: 'Queued', kind: 'task', status: 'queued', assigneeAgentId: 'outsider' })
    ledger.add({ title: 'Open', kind: 'task', status: 'waiting', assigneeAgentId: null })
    ledger.add({ title: 'Done', kind: 'task', status: 'done', assigneeAgentId: 'human' })
    ledger.add({ title: 'Stop', kind: 'task', status: 'cancelled', assigneeAgentId: null })
    const hiddenTask = ledger.add({ title: 'Hidden task', kind: 'task', status: 'draft' })
    ledger.denial.set(`${hiddenTask.id}:read`, named('SpaceStateError', 'page/forbidden'))
    ledger.add({ title: 'Blank', kind: 'task', status: null })
    ledger.add({ title: 'Old task', kind: 'task', status: 'running', lifecycle: 'trashed' })
    ledger.principals.set('outsider', { kind: 'agent' })
    services.tree.mockReturnValue([{
      objective: { id: 'root', title: 'Root' }, progress: 0.25, children: [{
        objective: { id: 'child', title: 'Child' }, progress: 0.5, children: [],
      }],
    }] as never)
    const page = board(ledger, [
      { kind: 'metric', id: 'running', title: 'Running', source: { kind: 'tasks', status: 'running' } },
      { kind: 'metric', id: 'child', title: 'Child metric', source: { kind: 'objective', objectiveId: 'child' } },
      { kind: 'metric', id: 'missing', title: 'Missing metric', source: { kind: 'objective', objectiveId: 'nope' } },
      { kind: 'line', id: 'line', title: 'Line', source: 'task-status' },
      { kind: 'bar', id: 'bar', title: 'Bar', source: 'objectives' },
      { kind: 'task-list', id: 'tasks', title: 'Tasks' },
      { kind: 'burndown', id: 'burn', title: 'Burn' },
      { kind: 'workload', id: 'load', title: 'Load' },
      {
        kind: 'agent-summary', id: 'sum', title: 'Sum', body: 'Body', authorId: 'old', generatedAt: at,
        sources: [shown.id, secret.id, other.id, trashed.id, 'absent'],
      },
      { kind: 'embedded-page', id: 'embed', title: 'Embed', pageId: shown.id },
    ])
    ledger.members.push({ spaceId: 'space', principalId: 'former', status: 'removed' })
    ledger.members.push({ spaceId: 'space', principalId: 'quiet', status: 'active' })
    await expect(controller.list(signal())).resolves.toMatchObject([{ id: page.id, preview: { kind: 'line', values: [1, 1, 1, 1, 1] } }])
    const view = await controller.get({ pageId: page.id }, signal())
    expect(view.page).toMatchObject({ id: page.id, title: 'Board', headRevisionId: page.headRevisionId })
    expect(view.cards.find(card => card.id === 'running')).toMatchObject({ value: 1, status: 'ok' })
    expect(view.cards.find(card => card.id === 'child')).toMatchObject({ value: 0.5, status: 'ok' })
    expect(view.cards.find(card => card.id === 'missing')).toMatchObject({ status: 'missing', value: null })
    expect(view.cards.find(card => card.id === 'line')).toMatchObject({
      points: [
        { label: 'queued', value: 1 }, { label: 'running', value: 1 }, { label: 'waiting', value: 1 },
        { label: 'done', value: 1 }, { label: 'cancelled', value: 1 },
      ],
      status: 'ok',
    })
    expect(view.cards.find(card => card.id === 'bar')).toMatchObject({ source: 'objectives', points: [{ label: 'Root', value: 0.25 }] })
    expect(view.cards.find(card => card.id === 'burn')).toMatchObject({ remaining: 3, done: 1, truncated: false })
    expect(view.cards.find(card => card.id === 'load')).toMatchObject({
      lanes: [
        { id: 'human', name: 'Ada', open: 1 },
        { id: 'quiet', name: 'quiet', open: 0 },
        { id: 'outsider', name: 'outsider', open: 1 },
        { id: '', open: 1, unassigned: true },
      ],
    })
    const summary = view.cards.find(card => card.id === 'sum')
    if (summary?.kind !== 'agent-summary') throw new Error('summary missing')
    expect(summary.sources).toEqual([
      { id: shown.id, access: 'visible', title: 'Shown' },
      { id: secret.id, access: 'denied' },
      { id: other.id, access: 'missing' },
      { id: trashed.id, access: 'missing' },
      { id: 'absent', access: 'missing' },
    ])
    expect(view.cards.find(card => card.id === 'embed')).toMatchObject({ access: 'visible', pageTitle: 'Shown' })
    expect(JSON.stringify(view)).not.toContain('Secret')
  })

  it('withholds objectives bound to another Space from a dashboard viewer', async () => {
    const { controller, ledger, services } = fixture({ objectivesSpaceId: 'other' })
    services.tree.mockReturnValue([{ objective: { id: 'root', title: 'Secret objective' }, progress: 0.5, children: [] }])
    const page = board(ledger, [
      { kind: 'metric', id: 'obj', title: 'Obj', source: { kind: 'objective', objectiveId: 'root' } },
      { kind: 'pie', id: 'pie', title: 'Pie', source: 'objectives' },
    ])
    const view = await controller.get({ pageId: page.id }, signal())
    expect(view.cards).toMatchObject([{ status: 'unavailable' }, { status: 'unavailable' }])
    expect(JSON.stringify(view)).not.toContain('Secret objective')
    expect(services.tree).not.toHaveBeenCalled()
  })

  it('turns objective failures into unavailable cards', async () => {
    const { controller, ledger, services } = fixture()
    services.tree.mockImplementation(() => { throw new Error('objectives down') })
    const page = board(ledger, [
      { kind: 'metric', id: 'obj', title: 'Obj', source: { kind: 'objective', objectiveId: 'root' } },
      { kind: 'pie', id: 'pie', title: 'Pie', source: 'objectives' },
    ])
    const view = await controller.get({ pageId: page.id }, signal())
    const statusOf = (card: DashboardCardView): string => (
      card.kind === 'metric' || card.kind === 'pie'
        ? card.status
        : ''
    )
    expect(view.cards.map(statusOf)).toEqual([
      'unavailable', 'unavailable',
    ])
  })

  it('caps the task sample', async () => {
    const { controller, ledger } = fixture({ config: { taskSampleLimit: 1 } })
    ledger.add({ title: 'Hidden', kind: 'task', status: 'running' })
    ledger.denial.set(`${ledger.pages[0]!.id}:read`, named('SpaceStateError', 'page/forbidden'))
    ledger.add({ title: 'First', kind: 'task', status: 'running', assigneeAgentId: 'human' })
    ledger.add({ title: 'Second', kind: 'task', status: 'queued', assigneeAgentId: 'human' })
    const page = board(ledger, [
      { kind: 'task-list', id: 'tasks', title: 'Tasks' },
    ])
    const view = await controller.get({ pageId: page.id }, signal())
    expect(view.cards.find(card => card.id === 'tasks')).toMatchObject({
      truncated: true, tasks: [{ title: 'First' }],
    })
  })

  it.each(['missing', 'other', 'plain', 'trashed', 'denied'] as const)('hides an unreadable dashboard as not found: %s', async (kind) => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [], {
      title: 'Secret board',
      spaceId: kind === 'other' ? 'other' : 'space',
      mediaType: kind === 'plain' ? 'text/plain' : DASHBOARD_MEDIA_TYPE,
      lifecycle: kind === 'trashed' ? 'trashed' : 'active',
    })
    if (kind === 'denied') ledger.denial.set(`${page.id}:read`, named('SpaceStateError', 'page/forbidden'))
    const pageId = kind === 'missing' ? 'absent' : page.id
    await expect(controller.get({ pageId }, signal())).rejects.toMatchObject({ code: 'dashboard/not-found' })
    await expect(controller.get({ pageId }, signal())).rejects.toThrow('The dashboard page is unavailable.')
  })

  it.each([
    ['{', 'json'],
    ['{"cards":[{}]}', 'schema'],
    [JSON.stringify({ cards: [{ kind: 'task-list', id: 'a', title: 'A' }, { kind: 'task-list', id: 'a', title: 'B' }] }), 'duplicate'],
  ] as const)('rejects stored text %s as %s', async (text, reason) => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [])
    page.text = text
    await expect(controller.get({ pageId: page.id }, signal())).rejects.toMatchObject({
      code: 'dashboard/invalid-document', details: { reason },
    })
  })

  it('rejects an empty revision and rethrows a parser failure that is not a document error', async () => {
    const { controller, ledger } = fixture()
    const empty = board(ledger, [])
    empty.text = null
    await expect(controller.get({ pageId: empty.id }, signal())).rejects.toMatchObject({ details: { reason: 'empty' } })
    const page = board(ledger, [])
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => { throw new TypeError('boom') })
    try {
      await expect(controller.get({ pageId: page.id }, signal())).rejects.toThrow(TypeError)
    } finally {
      parse.mockRestore()
    }
  })

  it('creates an empty dashboard and refuses a bad title or parent', async () => {
    const { controller, ledger } = fixture()
    await expect(controller.create({ title: 1 as never }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.create({ title: '   ' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.create({ title: 'x'.repeat(81) }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.create({ title: 'Ok', parentId: '' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    const solo = await controller.create({ title: 'Solo' }, signal())
    expect(ledger.getPage(solo.id)).toMatchObject({ parentId: null, audience: 'private' })
    expect(solo.shared).toBe(false)
    const created = await controller.create({ title: 'Ops', parentId: 'parent' }, signal())
    expect(created.title).toBe('Ops')
    const stored = ledger.getPage(created.id)
    expect(stored).toMatchObject({ mediaType: DASHBOARD_MEDIA_TYPE, parentId: 'parent', actorId: 'human', text: '{"cards":[]}' })
    await expect(controller.get({ pageId: created.id }, signal())).resolves.toMatchObject({ cards: [] })
  })

  it.each([
    [named('SpaceStateError', 'page/forbidden'), 'dashboard/forbidden'],
    [named('SpaceStateError', 'forbidden'), 'dashboard/forbidden'],
    [named('SpaceStateError', 'space/not-member'), 'dashboard/forbidden'],
    [named('SpaceStateError', 'page/not-found'), 'dashboard/not-found'],
    [named('SpaceStateError', 'page/locked'), 'dashboard/refused'],
    [named('SpaceRevisionConflictError'), 'dashboard/conflict'],
  ] as const)('maps ledger create failures', async (error, code) => {
    const { controller, ledger } = fixture()
    ledger.createError = error
    await expect(controller.create({ title: 'Ops' }, signal())).rejects.toMatchObject({ code })
  })

  it('rethrows ledger failures that are not Space state errors', async () => {
    const { controller, ledger } = fixture()
    ledger.createError = new Error('disk')
    await expect(controller.create({ title: 'Ops' }, signal())).rejects.toThrow('disk')
    ledger.createError = null
    await expect(controller.create({ title: 'Ops' }, signal())).rejects.toBeNull()
    ledger.createError = { code: 'page/forbidden' }
    await expect(controller.create({ title: 'Ops' }, signal())).rejects.toEqual({ code: 'page/forbidden' })
    ledger.createError = { name: 'SpaceStateError', code: 1 }
    await expect(controller.create({ title: 'Ops' }, signal())).rejects.toEqual({ name: 'SpaceStateError', code: 1 })
  })

  it('publishes an owner shared dashboard using the existing ACL and refuses stale or unauthorized changes', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [], { audience: 'private' })
    const request = { pageId: page.id, expectedHeadId: page.headRevisionId,
      edit: { kind: 'set-sharing' as const, shared: true, expectedShared: false } }
    const initial = await controller.get({ pageId: page.id }, signal())
    expect(initial).toMatchObject({ canShare: true, page: { shared: false } })
    expect(initial.reference).toBeUndefined()
    const shared = await controller.edit(request, signal())
    expect(shared).toMatchObject({ page: { shared: true, headRevisionId: page.headRevisionId }, reference: expect.any(String) as string })
    await expect(controller.edit(request, signal())).rejects.toMatchObject({ code: 'dashboard/conflict' })
    const unshare = { ...request, edit: { kind: 'set-sharing' as const, shared: false, expectedShared: true } }
    ledger.denial.set(`${page.id}:share`, named('SpaceStateError', 'page/forbidden'))
    await expect(controller.edit(unshare, signal())).rejects.toMatchObject({ code: 'dashboard/forbidden' })
    expect(page.audience).toBe('space')
    ledger.denial.clear()
    expect((await controller.edit(unshare, signal())).reference).toBeUndefined()
    expect(page.audience).toBe('private')
  })

  it('refuses to advertise inherited access below a private ancestor', async () => {
    const { controller, ledger } = fixture()
    const parent = ledger.add({ audience: 'private' })
    const page = board(ledger, [], { audience: 'private', parentId: parent.id })
    await expect(controller.get({ pageId: page.id }, signal())).resolves.toMatchObject({ canShare: false, page: { shared: false } })
    await expect(controller.edit({ pageId: page.id, expectedHeadId: page.headRevisionId,
      edit: { kind: 'set-sharing', shared: true, expectedShared: false } }, signal())).rejects
      .toMatchObject({ code: 'dashboard/refused', details: { reason: 'share-policy' } })
  })

  it('saves a document when the caller still holds the head and can write', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [{ kind: 'task-list', id: 'old', title: 'Old' }])
    const head = page.headRevisionId
    const next = { cards: [{ kind: 'task-list' as const, id: 'next', title: 'Next' }] }
    const saved = await controller.save({ pageId: page.id, expectedHeadId: head, document: next }, signal())
    expect(saved.cards).toMatchObject([{ id: 'next', kind: 'task-list' }])
    expect(saved.page.headRevisionId).not.toBe(head)
    ledger.denial.set(`${page.id}:write`, named('SpaceStateError', 'page/forbidden'))
    await expect(controller.save({ pageId: page.id, expectedHeadId: saved.page.headRevisionId, document: next }, signal()))
      .rejects.toMatchObject({ code: 'dashboard/forbidden', details: { reason: 'write' } })
  })

  it('moves cards without replacing denied sources and rejects a stale edit', async () => {
    const { controller, ledger } = fixture()
    const source = ledger.add({ title: 'Restricted' })
    ledger.denial.set(`${source.id}:read`, named('SpaceStateError', 'page/forbidden'))
    const page = board(ledger, [
      { kind: 'embedded-page', id: 'embed', title: 'Embed', pageId: source.id },
      { kind: 'task-list', id: 'tasks', title: 'Tasks' },
    ])
    const request = { pageId: page.id, expectedHeadId: page.headRevisionId, edit: {
      kind: 'move' as const, direction: 'earlier' as const, cardId: 'tasks',
    } }
    const edited = await controller.edit(request, signal())
    expect(edited.cards).toMatchObject([{ id: 'tasks' }, { id: 'embed', access: 'denied' }])
    expect(JSON.parse(page.text ?? 'null')).toMatchObject({ cards: [{ id: 'tasks' }, { id: 'embed', pageId: source.id }] })
    await expect(controller.edit(request, signal())).rejects.toMatchObject({ code: 'dashboard/conflict' })
  })

  it('reports a head conflict and a write that passes the first check then fails', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [])
    await expect(controller.save({ pageId: page.id, expectedHeadId: 'stale', document: { cards: [] } }, signal()))
      .rejects.toMatchObject({ code: 'dashboard/conflict' })
    ledger.denial.set(`${page.id}:write`, named('SpaceStateError', 'page/locked'))
    ledger.passes.set(`${page.id}:write`, 1)
    await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: { cards: [] } }, signal()))
      .rejects.toMatchObject({ code: 'dashboard/refused', details: { reason: 'page/locked' } })
  })

  it('rejects a document that is not JSON and a circular value', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [])
    await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: undefined as never }, signal()))
      .rejects.toMatchObject({ code: 'dashboard/invalid-document', details: { reason: 'json' } })
    const circular: { self?: unknown } = {}
    circular.self = circular
    await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: circular as never }, signal()))
      .rejects.toMatchObject({ details: { reason: 'json' } })
    await expect(controller.save({
      pageId: page.id, expectedHeadId: page.headRevisionId, document: { cards: [{ kind: 'nope' }] } as never,
    }, signal())).rejects.toMatchObject({ details: { reason: 'schema' } })
    const native = JSON.stringify
    let calls = 0
    const stringify = vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown) => {
      calls += 1
      if (calls === 1) throw new Error('explode')
      if (calls === 3) throw new Error('later')
      return native(value)
    })
    try {
      await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: { cards: [] } }, signal()))
        .rejects.toThrow('explode')
      calls = 1
      await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: { cards: [] } }, signal()))
        .rejects.toThrow('later')
    } finally {
      stringify.mockRestore()
    }
  })

  it('requires measurable cards and keeps the dashboard as the source of its first summary', async () => {
    const { ledger, controller } = fixture()
    const page = board(ledger, [])
    const create = () => controller.edit({ pageId: page.id, expectedHeadId: page.headRevisionId,
      edit: { kind: 'create-summary', id: 'summary', title: 'Summary', body: 'There are no tracked tasks.' } }, signal())
    await expect(create()).rejects.toMatchObject({ code: 'dashboard/refused', details: { reason: 'summary-source' } })
    await controller.edit({ pageId: page.id, expectedHeadId: page.headRevisionId, edit: { kind: 'add',
      card: { id: 'tasks', kind: 'metric', title: 'Tasks', source: { kind: 'tasks' } } } }, signal())
    const view = await create()
    expect(view.cards).toMatchObject([{ id: 'tasks' }, { id: 'summary', kind: 'agent-summary',
      body: 'There are no tracked tasks.', sources: [{ id: page.id, access: 'visible' }] }])
    await expect(create()).rejects.toMatchObject({ code: 'dashboard/refused', details: { reason: 'card-id' } })
  })

  it('rewrites one summary as the authenticated member and leaves other cards', async () => {
    const { controller, ledger } = fixture({ kind: 'agent' })
    ledger.members.push({ spaceId: 'space', principalId: 'previous', status: 'removed' })
    ledger.principals.set('previous', { kind: 'human', displayName: 'Departed author' })
    const page = board(ledger, [
      { kind: 'task-list', id: 'tasks', title: 'Tasks' },
      { kind: 'agent-summary', id: 'sum', title: 'Sum', body: 'old', authorId: 'previous', generatedAt: at, sources: [] },
    ])
    const old = await controller.get({ pageId: page.id }, signal())
    expect(old.cards.find(card => card.id === 'sum')).not.toHaveProperty('authorName')
    const rewritten = await controller.rewriteSummary({
      pageId: page.id, expectedHeadId: page.headRevisionId, cardId: 'sum', body: 'new', sources: ['source'],
    }, signal())
    const summary = rewritten.cards.find(card => card.id === 'sum')
    expect(summary).toMatchObject({ body: 'new', authorId: 'human', authorName: 'Ada', sources: [{ id: 'source', access: 'missing' }] })
    expect(summary?.kind === 'agent-summary' && summary.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(rewritten.cards.find(card => card.id === 'tasks')).toMatchObject({ kind: 'task-list' })
    await expect(controller.rewriteSummary({
      pageId: page.id, expectedHeadId: rewritten.page.headRevisionId, cardId: 'tasks', body: 'x', sources: [],
    }, signal())).rejects.toMatchObject({ code: 'dashboard/refused', details: { reason: 'card-kind' } })
    await expect(controller.rewriteSummary({
      pageId: page.id, expectedHeadId: rewritten.page.headRevisionId, cardId: 'absent', body: 'x', sources: [],
    }, signal())).rejects.toMatchObject({ code: 'dashboard/not-found', details: { reason: 'card' } })
    await expect(controller.rewriteSummary({
      pageId: page.id, expectedHeadId: rewritten.page.headRevisionId, cardId: 'sum', body: 'x'.repeat(4001), sources: [],
    }, signal())).rejects.toMatchObject({ code: 'dashboard/invalid-document' })
  })

  it('propagates an access check that is not a denial', async () => {
    const { controller, ledger } = fixture()
    const task = ledger.add({ title: 'Locked', kind: 'task', status: 'running' })
    ledger.denial.set(`${task.id}:read`, new Error('locked'))
    const page = board(ledger, [{ kind: 'task-list', id: 'tasks', title: 'Tasks' }])
    await expect(controller.get({ pageId: page.id }, signal())).rejects.toThrow('locked')
  })

  it('stops when the signal aborts before or during a read', async () => {
    const { controller, ledger, services } = fixture()
    const page = board(ledger, [])
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.list(aborted.signal)).rejects.toThrow()
    await expect(controller.get({ pageId: page.id }, aborted.signal)).rejects.toThrow()
    await expect(controller.create({ title: 'Ops' }, aborted.signal)).rejects.toThrow()
    const during = new AbortController()
    const original = ledger.listPages.bind(ledger)
    ledger.listPages = (spaceId) => {
      during.abort()
      return original(spaceId)
    }
    await expect(controller.list(during.signal)).rejects.toThrow()
    services.tree.mockImplementation(() => {
      during.abort()
      return [{ objective: { id: 'root', title: 'Root' }, progress: 1, children: [] }]
    })
    const again = new AbortController()
    services.tree.mockImplementation(() => {
      again.abort()
      return [{ objective: { id: 'root', title: 'Root' }, progress: 1, children: [] }]
    })
    await expect(controller.get({ pageId: page.id }, again.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('aborts after a write and before the follow-up read', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [])
    const active = new AbortController()
    const original = ledger.appendRevision.bind(ledger)
    ledger.appendRevision = async (...args) => {
      const revision = await original(...args)
      active.abort()
      return revision
    }
    await expect(controller.save({ pageId: page.id, expectedHeadId: page.headRevisionId, document: { cards: [] } }, active.signal))
      .rejects.toThrow()
  })

  it('rejects invalid limits and mounts without replacing the objective service', async () => {
    expect(Config({})).toMatchObject({
      maxCards: 24, maxTitleLength: 80, maxSummaryLength: 4000, maxSources: 16, taskSampleLimit: 200,
    })
    const invalid = [
      { maxCards: 0 }, { maxCards: 101 }, { maxCards: 1.5 }, { maxSources: -1 }, { taskSampleLimit: 0 }, { taskSampleLimit: 2001 },
    ]
    for (const input of invalid) {
      expect(() => Config(input as never)).toThrow()
    }
    const ctx = new Context()
    roots.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    ctx.provide('spaceRegistry', new Ledger() as never)
    ctx.provide('verifiedSpaceMember', (() => undefined) as never)
    ctx.provide('objectives', { tree: () => [], registerResolver: () => () => {} } as never)
    ctx.provide('residents', { get: () => undefined } as never)
    const objectives = ctx.objectives
    const automations = { list: () => [], get: () => undefined, runs: () => [] }
    ctx.provide('automations', automations as never)
    const fiber = ctx.plugin(plugin, { spaceId: 'space-1' })
    await fiber.await()
    expect(ctx.get('goalsPage')).toBeInstanceOf(GoalsController)
    expect(ctx.get('dashboardPage')).toBeInstanceOf(DashboardsController)
    expect(ctx.get('automationsPage')).toBeInstanceOf(plugin.AutomationsController)
    expect(ctx.get('appCenterPage')).toBeInstanceOf(plugin.AppCenterController)
    expect(ctx.objectives).toBe(objectives)
    expect(ctx.automations).toBe(automations)
    expect(plugin.name).toBe('client-ui-goals-dashboards')
    await fiber.dispose()
    expect(ctx.get('goalsPage')).toBeUndefined()
    expect(ctx.get('dashboardPage')).toBeUndefined()
    expect(ctx.get('automationsPage')).toBeUndefined()
    expect(ctx.get('appCenterPage')).toBeUndefined()
  })
})

describe('live Space pulse', () => {
  it('counts readable tasks before bounding the drill-down sample', async () => {
    const { controller, ledger } = fixture({ config: { taskSampleLimit: 1 }, objectivesSpaceId: 'other' })
    ledger.add({ title: 'Completed', kind: 'task', status: 'done' })
    ledger.add({ title: 'In progress', kind: 'task', status: 'running' })
    ledger.add({ title: 'Outside the Space', spaceId: 'other', kind: 'task', status: 'running' })
    const result = await controller.pulse(signal())
    expect(result.tasks).toMatchObject({ completed: 1, open: 1, total: 2, rows: [{ title: 'Completed' }] })
    expect(result.goals).toBeNull()
    expect(result.load).toMatchObject({ openTasks: 0 })
  })

  it('reports rule health and open agent tasks, and null without a rule engine', async () => {
    const { controller, ledger, ctx } = fixture({ objectivesSpaceId: 'other' })
    await expect(controller.pulse(signal())).resolves.toMatchObject({ automations: null })
    const page = ledger.add({ title: 'Scope', kind: 'content', status: null })
    const rules = [
      { id: 'live', name: 'Live', scopePage: page.id, enabled: true, trigger: { kind: 'record.created' } },
      { id: 'dead', name: 'Retired', scopePage: page.id, enabled: true, trigger: { kind: 'signal' } },
    ]
    ctx.provide('automations', {
      list: () => rules,
      runs: ({ ruleId }: { ruleId: string }) => ruleId === 'live'
        ? [{ startedAt: Date.now(), outcome: 'succeeded' }, { startedAt: 0, outcome: 'failed' }] : [],
    } as never)
    const result = await controller.pulse(signal())
    expect(result.automations).toMatchObject({ total: 2, active: 1, finishedRuns: 1, succeededRuns: 1 })
    expect(result.load).toEqual({ agents: 0, openTasks: 0, rows: [] })
  })

  it('averages objective progress and counts active objectives with a missing measurement', async () => {
    const { controller, services } = fixture()
    const node = (id: string, state: string, progress: number, measured: string, children: never[] = []) => ({
      objective: { id, title: id, state }, keyResults: [{ state: measured }], progress, children,
    })
    services.tree.mockReturnValue([
      node('stale', 'active', 0.2, 'no-data'), node('met', 'achieved', 1, 'no-data'), node('draft', 'draft', 0, 'ok'),
    ] as never)
    const result = await controller.pulse(signal())
    expect(result.goals).toMatchObject({ total: 2, progress: 0.6, missingMeasurements: 1 })
    services.tree.mockReturnValue([])
    await expect(controller.pulse(signal())).resolves.toMatchObject({ goals: { total: 0, progress: null, rows: [] } })
  })
})

describe('pulse automation health and agent load', () => {
  const WEEK = 604_800_000
  const rule = (id: string, scopePage: string, enabled = true, kind = 'record.created') =>
    ({ id, name: `Rule ${id}`, scopePage, enabled, trigger: { kind } })
  const resident = (id: string, name: string, pageId: string, patch: { state?: string; spaceId?: string } = {}) =>
    ({ id, name, state: patch.state ?? 'active', charter: { personaPage: { spaceId: patch.spaceId ?? 'space', pageId } } })

  it('counts only readable rules, recent finished runs, and runs on readable records', async () => {
    const { ctx, ledger, controller } = fixture({ config: { taskSampleLimit: 2 } })
    const scope = ledger.add({ title: 'Scope' })
    const hidden = ledger.add({ title: 'Hidden' })
    ledger.denial.set(`${hidden.id}:read`, named('SpaceStateError', 'page/forbidden'))
    const now = Date.now()
    const runs: Record<string, { startedAt: number; outcome: string; pageId?: string }[]> = {
      one: [
        { startedAt: now, outcome: 'running' }, { startedAt: now, outcome: 'succeeded', pageId: scope.id },
        { startedAt: now, outcome: 'failed' }, { startedAt: now, outcome: 'partial' },
        { startedAt: now - 2 * WEEK, outcome: 'succeeded' }, { startedAt: now, outcome: 'succeeded', pageId: hidden.id },
      ],
      two: [], three: [],
    }
    ctx.provide('automations', {
      list: () => [rule('one', scope.id), rule('two', scope.id, true, 'signal'), rule('secret', hidden.id), rule('three', scope.id, false)],
      runs: ({ ruleId }: { ruleId: string }) => runs[ruleId] ?? [],
    } as never)
    const { automations } = await controller.pulse(signal())
    expect(automations).toEqual({ total: 3, active: 1, finishedRuns: 3, succeededRuns: 1, rows: [
      { id: 'one', title: 'Rule one', enabled: true, outcome: 'running' },
      { id: 'two', title: 'Rule two', enabled: true, outcome: null },
    ] })
  })

  it('ranks readable active agents by open work and keeps the sample bounded', async () => {
    const { ledger, controller, services } = fixture({ config: { taskSampleLimit: 2 } })
    const anchor = ledger.add({ title: 'Anchor' })
    const hidden = ledger.add({ title: 'Hidden' })
    ledger.denial.set(`${hidden.id}:read`, named('SpaceStateError', 'page/forbidden'))
    for (const status of ['running', 'done', 'cancelled']) {
      ledger.add({ kind: 'task', status, assigneeAgentId: 'busy' })
    }
    ledger.add({ kind: 'task', status: 'running', assigneeAgentId: null })
    services.residents.mockReturnValue([
      resident('idle-b', 'Bea', anchor.id), resident('busy', 'Zed', anchor.id), resident('idle-a', 'Ada', anchor.id),
      resident('gone', 'Gone', anchor.id, { state: 'archived' }),
      resident('away', 'Away', anchor.id, { spaceId: 'other' }), resident('private', 'Private', hidden.id),
    ])
    const pulse = await controller.pulse(signal())
    expect(pulse.tasks).toMatchObject({ total: 4, open: 2, completed: 1 })
    expect(pulse.tasks.rows).toHaveLength(2)
    expect(pulse.load).toEqual({ agents: 3, openTasks: 1, rows: [
      { id: 'busy', title: 'Zed', open: 1, total: 3 }, { id: 'idle-a', title: 'Ada', open: 0, total: 0 },
    ] })
  })

  it('bounds the goal rows without bounding the totals', async () => {
    const { controller, services } = fixture({ config: { taskSampleLimit: 1 } })
    services.tree.mockReturnValue(['a', 'b'].map(id => (
      { objective: { id, title: id, state: 'achieved' }, keyResults: [], progress: 1, children: [] })))
    const { goals } = await controller.pulse(signal())
    expect(goals).toMatchObject({ total: 2, progress: 1, rows: [{ progress: 1 }] })
    expect(goals?.rows).toHaveLength(1)
  })
})

describe('list previews', () => {
  const chart = (kind: 'line' | 'bar' | 'pie', source: 'task-status' | 'objectives' | 'goal-history') =>
    ({ kind, id: `${kind}-${source}`, title: 'Chart', source }) as DashboardCard

  it('previews the first chart that has values and reuses one reading per source', async () => {
    const { controller, ledger, services } = fixture()
    ledger.add({ kind: 'task', status: 'running' })
    board(ledger, [chart('line', 'goal-history'), chart('bar', 'task-status')], { title: 'A' })
    board(ledger, [chart('pie', 'task-status')], { title: 'B' })
    board(ledger, [chart('bar', 'objectives')], { title: 'C' })
    const rows = await controller.list(signal())
    expect(rows.map(row => row.preview?.kind)).toEqual(['bar', 'pie', undefined])
    expect(rows[1]?.preview?.values).toContain(1)
    expect(services.tree).toHaveBeenCalledTimes(2)
  })

  it('has no goal-history preview when objectives cannot be read', async () => {
    const { controller, ledger, services } = fixture()
    services.tree.mockImplementation(() => { throw new Error('offline') })
    board(ledger, [chart('line', 'goal-history')])
    expect((await controller.list(signal()))[0]?.preview).toBeUndefined()
  })

  it('previews goal history from the root objectives\' key results', async () => {
    const { controller, ledger, services } = fixture()
    const now = Date.now()
    services.tree.mockReturnValue([{
      objective: { id: 'root', title: 'Root' }, progress: 0.5, children: [],
      keyResults: [{ ...hostNode().keyResults[0]!, history: [{ at: now - 1000, value: 50, state: 'ok', by: { kind: 'human', principal: 'owner' } }], createdAt: 0 }],
    }] as never)
    board(ledger, [chart('line', 'goal-history')])
    expect((await controller.list(signal()))[0]?.preview).toMatchObject({ kind: 'line' })
  })

  it('lists an unreadable document without card metadata', async () => {
    const { controller, ledger } = fixture()
    const page = board(ledger, [], { text: 'not a document' })
    expect(await controller.list(signal())).toEqual([
      { id: page.id, title: 'Board', headRevisionId: page.headRevisionId, shared: true },
    ])
  })

  it('passes on a failure that is not an unreadable document', async () => {
    const { controller, ledger } = fixture()
    board(ledger, [])
    const failure = new Error('storage')
    vi.spyOn(ledger, 'listRevisions').mockImplementation(() => { throw failure })
    await expect(controller.list(signal())).rejects.toBe(failure)
  })
})

describe('card operations', () => {
  const one = { kind: 'task-list', id: 'one', title: 'One' } as const
  const two = { kind: 'burndown', id: 'two', title: 'Two' } as const
  const note = { kind: 'agent-summary', id: 'note', title: 'Note', body: 'Old', authorId: 'x', generatedAt: at, sources: [] } as const

  function editing(cards: readonly DashboardCard[] = [one, two]) {
    const opened = fixture()
    const page = board(opened.ledger, cards)
    const apply = (edit: unknown, head = page.headRevisionId) =>
      opened.controller.edit({ pageId: page.id, expectedHeadId: head, edit: edit as never }, signal())
    return { ...opened, page, apply }
  }

  it('reorders and removes cards, clamping a move at the start', async () => {
    const { apply } = editing()
    const ids = async (edit: unknown) => (await apply(edit)).cards.map(card => card.id)
    await expect(ids({ kind: 'move', cardId: 'one', direction: 'earlier' })).resolves.toEqual(['one', 'two'])
    await expect(ids({ kind: 'move', cardId: 'one', direction: 'later' })).resolves.toEqual(['two', 'one'])
    await expect(ids({ kind: 'remove', cardId: 'two' })).resolves.toEqual(['one'])
  })

  it('rewrites only a summary card, recording this member as author', async () => {
    const { apply } = editing([one, note])
    const view = await apply({ kind: 'rewrite', cardId: 'note', body: 'New' })
    expect(view.cards[1]).toMatchObject({ body: 'New', authorId: 'human' })
    await expect(apply({ kind: 'rewrite', cardId: 'one', body: 'New' }, view.page.headRevisionId))
      .rejects.toMatchObject({ code: 'dashboard/not-found' })
  })

  it.each([
    ['a duplicate card id', { kind: 'add', card: one }, { code: 'dashboard/refused', details: { reason: 'card-id' } }],
    ['a summary added as a card', { kind: 'add', card: note }, { code: 'dashboard/refused', details: { reason: 'card-kind' } }],
    ['moving an unknown card', { kind: 'move', cardId: 'nope', direction: 'later' }, { code: 'dashboard/not-found' }],
    ['an unknown direction', { kind: 'move', cardId: 'one', direction: 'up' }, { code: 'gateway/bad-request' }],
    ['an unknown operation', { kind: 'replace' }, { code: 'gateway/bad-request' }],
    ['a missing operation', undefined, { code: 'gateway/bad-request' }],
  ])('refuses %s', async (_label, edit, expected) => {
    const { apply, page } = editing()
    const head = page.headRevisionId
    await expect(apply(edit)).rejects.toMatchObject(expected)
    expect(page.headRevisionId).toBe(head)
  })
})

describe('sharing and Trash admission', () => {
  function stored() {
    const opened = fixture()
    const page = board(opened.ledger, [])
    const trash = (trashed: unknown, head = page.headRevisionId, pageId = page.id, abort = signal()) =>
      opened.controller.setTrashed({ pageId, expectedHeadId: head, trashed: trashed as boolean }, abort)
    return { ...opened, page, trash }
  }

  it('moves a dashboard to Trash and back at the same head', async () => {
    const { page, trash } = stored()
    await expect(trash(true)).resolves.toEqual({ id: page.id, title: 'Board', headRevisionId: page.headRevisionId })
    expect(page.lifecycle).toBe('trashed')
    await trash(false)
    expect(page.lifecycle).toBe('active')
  })

  it('refuses an untyped selection, an unavailable page, a reader, and a stale head', async () => {
    const { ledger, page, trash } = stored()
    const note = ledger.add({ title: 'Note' })
    const foreign = board(ledger, [], { spaceId: 'other' })
    await expect(trash('yes')).rejects.toMatchObject({ code: 'gateway/bad-request' })
    for (const id of ['absent', note.id, foreign.id]) {
      await expect(trash(true, page.headRevisionId, id)).rejects.toMatchObject({ code: 'dashboard/not-found' })
    }
    await expect(trash(false)).rejects.toMatchObject({ code: 'dashboard/not-found' })
    await expect(trash(true, 'older')).rejects.toMatchObject({ code: 'dashboard/conflict' })
    ledger.denial.set(`${page.id}:write`, named('SpaceStateError', 'page/forbidden'))
    await expect(trash(true)).rejects.toMatchObject({ code: 'dashboard/forbidden' })
    ledger.denial.set(`${page.id}:read`, named('SpaceStateError', 'page/forbidden'))
    await expect(trash(true)).rejects.toMatchObject({ code: 'dashboard/not-found' })
    expect(page.lifecycle).toBe('active')
  })

  it('refuses untyped sharing selections and a caller who changed before the write', async () => {
    const { controller, page, services, ledger } = stored()
    const share = (shared: unknown, expectedShared: unknown) => controller.edit({
      pageId: page.id, expectedHeadId: page.headRevisionId,
      edit: { kind: 'set-sharing', shared: shared as boolean, expectedShared: expectedShared as boolean },
    }, signal())
    await expect(share('no', true)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(share(false, 1)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    ledger.members.push({ spaceId: 'space', principalId: 'other-human', status: 'active' })
    ledger.principals.set('other-human', { kind: 'account' })
    services.member.mockReturnValueOnce({ spaceId: 'space', principalId: 'human' })
      .mockReturnValue({ spaceId: 'space', principalId: 'other-human' })
    await expect(share(false, true)).rejects.toMatchObject({ code: 'dashboard/forbidden', details: { reason: 'share' } })
    expect(page.audience).toBe('space')
  })
})
