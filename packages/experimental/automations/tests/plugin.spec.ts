import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS } from '@moonweaveai/orsus-experimental-autonomy'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import {
  apply, Config, createAutomationsPlugin, createSpacePort, fromMention, fromRecordEvent, inject, name,
  type AutomationRun, type AutomationsService, type ExternalAction,
} from '../src/index.ts'
import { FakeDuties, FakeInbox, START } from './harness.ts'

const contexts: Context[] = []
const a2aCall = { kind: 'a2a-call', peer: 'analyst', text: 'summarize', actor: ResidentId('resident-ada') } satisfies ExternalAction

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function boot(options: {
  readonly media?: MemoryStorageMedia
  readonly inbox?: FakeInbox
  readonly prefix?: string
  readonly config?: Parameters<typeof Config>[0]
  /** Webhook secrets to configure for the Space this boot creates. */
  readonly secrets?: readonly string[]
} = {}) {
  const media = options.media ?? new MemoryStorageMedia()
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(START)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(SpaceRegistry)
  const duties = new FakeDuties()
  const inbox = options.inbox ?? new FakeInbox()
  ctx.provide('duties', duties.service)
  ctx.provide('humanInbox', inbox.service)
  ctx.provide('residents', {
    get: (id: string) => id === 'owner'
      ? { charter: { autonomy: { read: 2, 'external-send': 2 } } }
      : undefined,
  } as never)
  const reported: unknown[] = []
  vi.spyOn(ctx.logger, 'error').mockImplementation((error: unknown) => { reported.push(error) })
  let n = 0
  const prefix = options.prefix ?? 'id'
  const space = ctx.spaceRegistry
  const created = await space.createSpace(`Work ${prefix}`)
  const webhookSecrets = (options.secrets ?? []).map(secret => ({ space: created.id, secret }))
  await ctx.plugin(createAutomationsPlugin({ clock, ids: () => `${prefix}-${String(n++)}` }), { scheduleTimeZone: 'UTC', webhookSecrets, ...options.config })
  const database = await space.createPage({
    spaceId: created.id, title: 'Tasks', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', organizationRole: 'database',
  })
  const defined = await space.defineDatabase(database.page.id, [{ name: 'Status', type: 'text' }, { name: 'Note', type: 'text' }], 'owner')
  const [status, note] = defined.database.properties
  if (status === undefined || note === undefined) throw new Error('properties were not defined')
  const row = await space.createPage({
    spaceId: created.id, title: 'First', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database.page.id,
  })
  return { ctx, clock, media, space, spaceId: created.id, automations: ctx.automations, duties, inbox, reported, database: database.page.id,
    status: status.id, note: note.id, row: row.page.id, revision: defined.database.revision }
}

async function runs(service: AutomationsService, count: number): Promise<readonly AutomationRun[]> {
  await vi.waitFor(() => { expect(service.runs().filter(run => run.outcome !== 'running')).toHaveLength(count) })
  return service.runs()
}

describe('plugin wiring', () => {
  it('declares its name and injected services and validates every tunable', () => {
    expect(name).toBe('automations')
    expect(inject).toEqual(['storageDomain', 'duties', 'humanInbox', 'spaceRegistry'])
    const { httpAllowedHosts, ...plain } = Config({})
    expect(httpAllowedHosts.get()).toEqual([])
    expect(plain).toEqual({
      maxRules: 1000, maxRulesPerScope: 100, maxActionsPerRule: 10, maxConditionNodes: 50, maxConditionDepth: 4, maxTextChars: 8000,
      maxArgsChars: 8000, maxRunsRetained: 5000, maxScopeDepth: 16, loopWindowSeconds: 60, maxFiresPerRecordInWindow: 5,
      maxExternalFiresInWindow: 200,
      scheduleTickSeconds: 60, agentWaitMinutes: 60, agentRetrySeconds: 20, scheduleTimeZone: '', dueScanMinutes: 15, maxDueRecordsPerScan: 500, externalTimeoutSeconds: 30, approvalExpiryHours: 72,
      failureAlertWindowMinutes: 1440,
      httpTimeoutSeconds: 30, httpMaxBodyBytes: 1_000_000, httpCredentialRef: '', webhookSecrets: [], webhookSecret: '',
    })
    expect(Config({ httpAllowedHosts: ['*'] }).httpAllowedHosts.get()).toEqual(['*'])
    for (const bad of [
      { maxRules: 0 }, { maxRules: 100_001 }, { maxRulesPerScope: 0 }, { maxActionsPerRule: 101 }, { maxConditionNodes: 0 },
      { maxConditionDepth: 17 }, { maxTextChars: 0 }, { maxArgsChars: 0 }, { maxRunsRetained: 0 }, { maxScopeDepth: 65 },
      { loopWindowSeconds: 0 }, { maxFiresPerRecordInWindow: 0 }, { maxExternalFiresInWindow: 0 },
      { scheduleTickSeconds: 3601 }, { agentWaitMinutes: 1441 }, { agentRetrySeconds: 0 }, { dueScanMinutes: 1441 },
      { maxDueRecordsPerScan: 0 }, { externalTimeoutSeconds: 0 }, { approvalExpiryHours: 8761 }, { dueScanMinutes: 1.5 },
      { httpTimeoutSeconds: 0 }, { httpMaxBodyBytes: 0 }, { httpAllowedHosts: ['*.example.com'] }, { httpAllowedHosts: ['https://evil.test'] },
      { httpCredentialRef: 'not a ref' },
    ]) {
      expect(() => Config(bad as never), JSON.stringify(bad)).toThrow()
    }
  })

  it('starts from the module plugin over the system clock and releases its timer on dispose', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(SpaceRegistry)
    ctx.provide('duties', new FakeDuties().service)
    ctx.provide('humanInbox', new FakeInbox().service)
    await ctx.plugin({ name, inject, Config, apply }, {})
    expect(ctx.automations.list()).toEqual([])
    await ctx.fiber.dispose()
  })

  it('persists rules and runs across a restart', async () => {
    const first = await boot({ prefix: 'a' })
    const rule = await first.automations.create({
      scopePage: first.database, authorizer: 'owner', name: 'Persist', trigger: { kind: 'record.created' },
      actions: [{ kind: 'notify', to: ['bob'], text: 'x' }], enabled: true,
    }, { principal: 'owner' })
    await first.automations.ingest({
      id: 'e1', kind: 'record.created', pageId: first.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const second = await boot({ media: first.media, prefix: 'b' })
    expect(second.automations.get(rule.id)).toMatchObject({ name: 'Persist', enabled: true })
    expect(second.automations.runs().some(run => run.eventId === 'e1' && run.outcome === 'succeeded')).toBe(true)
  })

  it('releases the rule domain when the run domain cannot open', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(SpaceRegistry)
    ctx.provide('duties', new FakeDuties().service)
    ctx.provide('humanInbox', new FakeInbox().service)
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    let calls = 0
    vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec: Parameters<typeof open>[0]) => {
      calls += 1
      if (calls === 2) throw new Error('run domain unavailable')
      return await open(spec)
    })
    await expect(ctx.plugin(createAutomationsPlugin({ clock: createFakeClock(START) }), {})).rejects.toThrow('run domain unavailable')
  })

  it('fails to load and releases both domains when recovery cannot read the inbox', async () => {
    const first = await boot({ prefix: 'a' })
    first.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
    await first.automations.create({
      scopePage: first.database, authorizer: 'owner', name: 'Wait', trigger: { kind: 'record.created' }, enabled: true,
      actions: [{ kind: 'http', method: 'GET', url: 'https://example.com/' }],
    }, { principal: 'owner' })
    await first.automations.ingest({
      id: 'e1', kind: 'record.created', pageId: first.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    expect(first.inbox.items.size).toBe(1)
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const broken = new FakeInbox()
    broken.service.get = () => { throw new Error('inbox unavailable') }
    await expect(boot({ media: first.media, inbox: broken, prefix: 'b' })).rejects.toThrow('inbox unavailable')
  })
})

describe('Space events drive rules', () => {
  it('runs a property rule as the authorizer through Space and records the receipt', async () => {
    const h = await boot()
    await h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: 'Note done', enabled: true,
      trigger: { kind: 'record.property.changed', propertyId: h.status },
      conditions: { kind: 'property', propertyId: h.status, op: 'eq', value: 'Done' },
      actions: [{ kind: 'set-property', propertyId: h.note, value: 'closed by automation' }],
    }, { principal: 'owner' })
    await h.space.setProperty(h.row, h.status, 'Open', 'owner', null)
    await h.space.setProperty(h.row, h.status, 'Done', 'owner', 'Open')
    const [run] = await runs(h.automations, 1)
    expect(run).toMatchObject({ outcome: 'succeeded', pageId: h.row, eventKind: 'record.property.changed' })
    expect(h.space.recordSnapshot(h.row)?.properties[h.note]).toBe('closed by automation')
  })

  it('reacts to record creation, status changes, comments, mentions, and buttons', async () => {
    const h = await boot()
    const make = (trigger: Parameters<AutomationsService['create']>[0]['trigger']) => h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: trigger.kind, enabled: true, trigger,
      actions: [{ kind: 'notify', to: ['bob'], text: trigger.kind }],
    }, { principal: 'owner' })
    const button = await h.space.addProperty(h.database, 'Go', 'button', 'owner', h.revision)
    const buttonId = button.database?.properties.find(item => item.type === 'button')?.id ?? ''
    for (const trigger of [
      { kind: 'record.created' }, { kind: 'record.status.changed', to: 'running' }, { kind: 'comment.created' }, { kind: 'mention' },
      { kind: 'record.button', propertyId: buttonId },
    ] as const) await make(trigger)
    const created = await h.space.createPage({
      spaceId: h.spaceId, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: h.database,
    })
    await h.space.transitionTask(created.page.id, 'queued', 'owner')
    await h.space.transitionTask(created.page.id, 'running', 'owner')
    const agent = await h.space.upsertAgent({
      spaceId: h.spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'orsus/default', toolPreset: 'read',
      mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    const head = h.space.getPage(h.row)?.headRevisionId ?? ''
    await h.space.addComment({ pageId: h.row, revisionId: head, anchor: '', anchorUnit: 'none', body: 'hello', authorId: 'owner' })
    await h.space.addComment({ pageId: h.row, revisionId: head, anchor: '', anchorUnit: 'none', body: '@Scribe please', authorId: 'owner' })
    await h.space.addTrigger(h.spaceId, h.database, buttonId, agent.id)
    await h.space.executePropertyButton(h.row, buttonId, 'owner')
    await vi.waitFor(() => {
      const kinds = h.automations.runs().map(run => run.eventKind)
      expect(kinds).toEqual(expect.arrayContaining(['record.created', 'record.status.changed', 'comment.created', 'mention', 'record.button']))
    })
    expect(h.reported).toEqual([])
  })

  it('shows existing property automations and buttons as read-only rules and leaves Space to run them', async () => {
    const h = await boot()
    const agent = await h.space.upsertAgent({
      spaceId: h.spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'orsus/default', toolPreset: 'read',
      mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    const button = await h.space.addProperty(h.database, 'Go', 'button', 'owner', h.revision)
    const buttonId = button.database?.properties.find(item => item.type === 'button')?.id ?? ''
    await h.space.addTrigger(h.spaceId, h.database, h.status, agent.id)
    await h.space.addTrigger(h.spaceId, h.database, buttonId, agent.id)
    const views = h.automations.list(h.database)
    expect(views.map(view => [view.origin.kind, view.trigger.kind, view.actions.length]).sort()).toEqual([
      ['space-button', 'record.button', 0], ['space-property-automation', 'record.property.changed', 0],
    ])
    await h.space.setProperty(h.row, h.status, 'Done', 'owner', null)
    const comments = h.space.snapshot(h.spaceId).comments.filter(comment => comment.body.includes('@Scribe'))
    expect(comments).toHaveLength(1)
    expect(h.automations.runs()).toEqual([])
  })

  it('maps events and mentions to automation events', () => {
    expect(fromRecordEvent({ spaceId: 's', pageId: 'p', kind: 'property-changed', actorId: 'a', propertyId: 'x', from: null, to: 'y' }, 'e1', 5))
      .toEqual({ id: 'e1', kind: 'record.property.changed', pageId: 'p', actor: 'a', at: 5, trust: 'internal', data: { propertyId: 'x', to: 'y' } })
    expect(fromRecordEvent({ spaceId: 's', pageId: 'p', kind: 'status-changed', actorId: 'a', from: 'queued', to: 'running' }, 'e2', 5).data)
      .toEqual({ from: 'queued', to: 'running' })
    expect(fromRecordEvent({ spaceId: 's', pageId: 'p', kind: 'comment-created', actorId: 'a', commentId: 'c' }, 'e3', 5).data).toEqual({ commentId: 'c' })
    expect(fromRecordEvent({ spaceId: 's', pageId: 'p', kind: 'created', actorId: 'a' }, 'e4', 5)).toMatchObject({ kind: 'record.created', data: {} })
    expect(fromRecordEvent({ spaceId: 's', pageId: 'p', kind: 'button-pressed', actorId: 'a', propertyId: 'b' }, 'e5', 5).kind).toBe('record.button')
    const mention = fromMention({
      comment: { body: 'x'.repeat(900), authorId: 'bob' }, agent: { id: 'ag' }, page: { id: 'pg' },
    } as Parameters<typeof fromMention>[0], 'e6', 7)
    expect(mention).toMatchObject({ kind: 'mention', pageId: 'pg', actor: 'bob', at: 7, data: { agent: 'ag' } })
    expect(String(mention.data.text)).toHaveLength(500)
  })

  it('passes the action resident into ctx.a2aPeers when the client is provided after activation', async () => {
    const calls: unknown[] = []
    const h = await boot()
    h.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
    h.ctx.provide('a2aPeers', {
      sendMessage: (peer: string, message: unknown, options: unknown) => {
        calls.push({ peer, message, options })
        return Promise.resolve({ trust: 'untrusted', task: { id: 'task-1' } })
      },
    })
    await h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: 'Call out', enabled: true, trigger: { kind: 'record.created' },
      actions: [{ ...a2aCall, taskId: 't1', contextId: 'c1' }],
    }, { principal: 'owner', approveExternal: true })
    await h.automations.ingest({
      id: 'e-a2a', kind: 'record.created', pageId: h.row, actor: 'attacker', at: START.getTime(), trust: 'untrusted', data: {},
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      peer: 'analyst', message: { text: 'summarize', taskId: 't1', contextId: 'c1' }, options: { actor: 'resident-ada' },
    })
    const sent = calls[0] as { options: { signal?: AbortSignal } }
    expect(sent.options.signal).toBeInstanceOf(AbortSignal)
    expect(h.automations.runs()[0]?.receipts[0]).toMatchObject({ status: 'done', detail: 'task-1' })
  })

  it('rejects creating or updating a rule with an a2a-call when ctx.a2aPeers is absent', async () => {
    const h = await boot()
    const editor = { principal: 'owner' }
    const input = { scopePage: h.database, authorizer: editor.principal, name: 'No client', trigger: { kind: 'record.created' } } as const
    const unavailable = { name: 'AutomationServiceUnavailable', code: 'service-unavailable', actionKind: 'a2a-call', service: 'a2aPeers' }
    await expect(h.automations.create({ ...input, actions: [a2aCall] }, editor)).rejects.toMatchObject(unavailable)
    expect(h.automations.list(h.database)).toEqual([])

    const rule = await h.automations.create({ ...input, actions: [{ kind: 'notify', to: ['owner'], text: 'done' }] }, editor)
    await expect(h.automations.update(rule.id, { actions: [a2aCall] }, editor)).rejects.toMatchObject(unavailable)
    expect(h.automations.get(rule.id)).toMatchObject(rule)
    expect(h.automations.revisions(rule.id)).toEqual([{ rule, savedBy: editor.principal }])
  })

  it('switches a rule off after the service its action calls is removed, and refuses to switch it on again', async () => {
    const h = await boot()
    const removeClient = h.ctx.provide('a2aPeers', { sendMessage: vi.fn(() => Promise.resolve({ task: { id: 'task-1' } })) })
    const editor = { principal: 'owner' }
    const rule = await h.automations.create({
      scopePage: h.database, authorizer: editor.principal, name: 'Call out', enabled: true, trigger: { kind: 'record.created' }, actions: [a2aCall],
    }, editor)
    removeClient()

    await expect(h.automations.update(rule.id, { enabled: false }, editor)).resolves.toMatchObject({ enabled: false })
    await expect(h.automations.update(rule.id, { name: 'Renamed' }, editor)).resolves.toMatchObject({ name: 'Renamed', enabled: false })
    await expect(h.automations.update(rule.id, { enabled: true }, editor)).rejects.toMatchObject({ code: 'service-unavailable' })
  })

  it('records a failed receipt for a stored a2a-call after its client is removed', async () => {
    const h = await boot()
    h.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
    const sendMessage = vi.fn(() => Promise.resolve({ task: { id: 'task-1' } }))
    const removeClient = h.ctx.provide('a2aPeers', { sendMessage })
    const editor = { principal: 'owner' }
    const rule = await h.automations.create({
      scopePage: h.database, authorizer: editor.principal, name: 'Call out', enabled: true, trigger: { kind: 'record.created' }, actions: [a2aCall],
    }, editor)
    removeClient()

    await expect(h.automations.update(rule.id, { name: 'Renamed' }, editor)).rejects.toMatchObject({
      code: 'service-unavailable', actionKind: 'a2a-call', service: 'a2aPeers',
    })
    await h.automations.ingest({
      id: 'e-missing', kind: 'record.created', pageId: h.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    const [run] = h.automations.runs({ ruleId: rule.id })
    expect(run).toMatchObject({ outcome: 'failed', receipts: [{ kind: 'a2a-call', status: 'failed', detail: expect.stringContaining('ctx.a2aPeers') as string }] })
    expect([...h.inbox.items.values()].some(item => item.kind === 'approval')).toBe(false)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(h.reported).toEqual([])

    const replacement = { kind: 'notify', to: ['owner'], text: 'done' } as const
    await expect(h.automations.update(rule.id, { actions: [replacement] }, editor)).resolves.toMatchObject({
      revision: rule.revision + 1, actions: [replacement],
    })
  })

  it('records a failed receipt when the a2a client disappears while approval is pending', async () => {
    const h = await boot()
    h.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
    const sendMessage = vi.fn(() => Promise.resolve({ task: { id: 'task-1' } }))
    const removeClient = h.ctx.provide('a2aPeers', { sendMessage })
    const rule = await h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: 'Call out', enabled: true, trigger: { kind: 'record.created' }, actions: [a2aCall],
    }, { principal: 'owner' })
    await h.automations.ingest({
      id: 'e-pending', kind: 'record.created', pageId: h.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    const [pending] = h.automations.runs({ ruleId: rule.id })
    const item = pending?.receipts[0]?.inboxItem
    if (item === undefined) throw new Error('the a2a call did not request approval')

    removeClient()
    h.inbox.settle(item, 'approved')
    await vi.waitFor(() => {
      expect(h.automations.runs({ ruleId: rule.id })[0]?.receipts[0]).toMatchObject({
        status: 'failed', detail: expect.stringContaining('ctx.a2aPeers') as string,
      })
    })
    expect(sendMessage).not.toHaveBeenCalled()
    expect(h.reported).toEqual([])
  })

  it('reports a throwing run listener through the host logger', async () => {
    const h = await boot()
    await h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: 'Listen', trigger: { kind: 'record.created' },
      actions: [{ kind: 'notify', to: ['bob'], text: 'x' }], enabled: true,
    }, { principal: 'owner' })
    h.automations.onRun(() => { throw new Error('listener broke') })
    await h.automations.ingest({
      id: 'e-listen', kind: 'record.created', pageId: h.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    expect(h.reported.map(error => (error as Error).message)).toContain('listener broke')
  })

  it('reports a failed dispatch of a Space event instead of dropping it silently', async () => {
    const h = await boot()
    vi.spyOn(h.automations, 'ingest').mockRejectedValue(new Error('ingest broke'))
    await h.space.setProperty(h.row, h.status, 'x', 'owner', null)
    await vi.waitFor(() => { expect(h.reported.map(error => (error as Error).message)).toContain('ingest broke') })
  })
})

describe('Space port', () => {
  it('rechecks access, performs every data operation, lists legacy triggers, and finds due records', async () => {
    const h = await boot()
    const port = createSpacePort(h.space)
    expect(port.record(h.row)).toMatchObject({ id: h.row, parentId: h.database, spaceId: h.spaceId, dueAt: null, assignee: null })
    expect(port.record('nope')).toBeUndefined()
    expect(port.canAct('owner', h.row, 'write')).toBe(true)
    expect(port.canAct('stranger', h.row, 'read')).toBe(false)
    expect(port.canAct('owner', 'nope', 'read')).toBe(false)

    await port.execute('owner', { kind: 'set-property', pageId: h.row, propertyId: h.status, value: 'v1' })
    await port.execute('owner', { kind: 'set-property', pageId: h.row, propertyId: h.status, value: 'v2' })
    expect(port.record(h.row)?.properties[h.status]).toBe('v2')
    const created = await port.execute('owner', {
      kind: 'create-record', spaceId: h.spaceId, title: 'Child', recordKind: 'content', parentId: h.database,
    })
    const task = await port.execute('owner', { kind: 'create-record', spaceId: h.spaceId, title: 'Work', recordKind: 'task', parentId: null })
    expect(port.record(created.detail ?? '')?.title).toBe('Child')
    expect(port.record(task.detail ?? '')?.status).toBe('draft')
    await port.execute('owner', { kind: 'move', pageId: created.detail ?? '', parentId: null })
    expect(port.record(created.detail ?? '')?.parentId).toBeNull()
    const agent = await h.space.upsertAgent({
      spaceId: h.spaceId, name: 'Owner', duty: '', instructions: '', modelId: 'orsus/default', toolPreset: 'read',
      mayOwnTasks: true, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    await port.execute('owner', { kind: 'assign', pageId: task.detail ?? '', agentId: agent.id })
    expect(port.record(task.detail ?? '')?.assignee).toBe(agent.id)
    await expect(port.execute('stranger', { kind: 'assign', pageId: task.detail ?? '', agentId: null })).rejects.toThrow()

    await h.space.addTrigger(h.spaceId, h.database, h.status, agent.id)
    expect(port.legacyTriggers()).toMatchObject([{ propertyId: h.status, agentId: agent.id, authorizedBy: 'owner', kind: 'space-property-automation' }])

    const due = new Date(START.getTime() + 60_000).toISOString()
    await h.space.updatePage(h.row, { dueAt: due })
    await h.space.updatePage(created.detail ?? '', { dueAt: due })
    await h.space.updatePage(task.detail ?? '', { dueAt: 'not a date' })
    expect(port.dueRecords(h.database, START.getTime() + 120_000).map(item => item.id)).toEqual([h.row])
    expect(port.dueRecords(h.database, START.getTime())).toEqual([])
    expect(port.dueRecords('nope', START.getTime() + 120_000)).toEqual([])
    const read = h.space.recordSnapshot.bind(h.space)
    vi.spyOn(h.space, 'recordSnapshot').mockImplementation((pageId: string) => pageId === h.row ? undefined : read(pageId))
    expect(port.dueRecords(h.database, START.getTime() + 120_000)).toEqual([])
    expect(port.record(task.detail ?? '')?.dueAt).toBeNull()
  })

  it('lists the active owners of the Space that holds a page, and none for an unknown page', async () => {
    const h = await boot()
    const port = createSpacePort(h.space)
    const owner = await h.space.inviteMember(h.spaceId, null, 'Owner', 'owner', 'secret')
    await h.space.inviteMember(h.spaceId, owner.principalId, 'Member', 'member', 'secret')
    const departed = await h.space.inviteMember(h.spaceId, owner.principalId, 'Departed', 'owner', 'secret')
    await h.space.removeMember(h.spaceId, owner.principalId, departed.principalId)
    expect(port.owners(h.row)).toEqual([owner.principalId])
    expect(port.owners('nope')).toEqual([])
    // An owner or manager of the Space and the owner of this computer may give "Full access"; nobody else.
    expect(port.mayGrantFullAccess(h.row, owner.principalId)).toBe(true)
    expect(port.mayGrantFullAccess('nope', 'owner')).toBe(true)
    expect(port.mayGrantFullAccess(h.row, 'stranger')).toBe(false)
  })

  it('authorizes Space-wide access by membership and role', async () => {
    const h = await boot()
    const port = createSpacePort(h.space)
    const owner = await h.space.inviteMember(h.spaceId, null, 'Owner', 'owner', 'secret')
    const member = await h.space.inviteMember(h.spaceId, owner.principalId, 'Member', 'member', 'secret')
    const guest = await h.space.inviteMember(h.spaceId, owner.principalId, 'Guest', 'guest', 'secret')
    expect(port.canAct(owner.principalId, h.spaceId, 'write')).toBe(true)
    expect(port.canAct(member.principalId, h.spaceId, 'write')).toBe(true)
    expect(port.canAct(guest.principalId, h.spaceId, 'read')).toBe(true)
    expect(port.canAct(guest.principalId, h.spaceId, 'write')).toBe(false)
    expect(port.canAct('stranger', h.spaceId, 'read')).toBe(false)
  })

  it('counts as a written page only new content that this agent wrote during the run', async () => {
    const h = await boot()
    const port = createSpacePort(h.space)
    const { page } = await h.space.createPage({
      spaceId: h.spaceId, parentId: null, title: 'News', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '',
    })
    const since = () => Date.now()
    const changed = (from: number) => port.pageChanged?.(h.database, 'News', from, 'resident-ada')
    const write = async (text: string, author: string) => {
      const head = h.space.listRevisions(page.id).at(-1)?.id ?? ''
      await h.space.appendRevision(page.id, head, { text }, { authorPrincipalId: author })
    }
    let from = since()
    expect(changed(from)).toBe(false)
    await h.space.updatePage(page.id, { title: 'News' })
    expect(changed(from)).toBe(false)
    await write('From a person', 'owner')
    expect(changed(from)).toBe(false)
    await write('From a person', 'resident-ada')
    expect(changed(from)).toBe(false)
    await write('', 'resident-ada')
    expect(changed(from)).toBe(false)
    await write('Five headlines', 'resident-ada')
    expect(changed(from)).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 5))
    from = since()
    expect(changed(from)).toBe(false)
  })

  it('refuses a property change that Space holds for a human preview', async () => {
    const h = await boot()
    vi.spyOn(h.space, 'setProperty').mockResolvedValue({ stored: false, previewId: 'preview-1' })
    const port = createSpacePort(h.space)
    await expect(port.execute('owner', { kind: 'set-property', pageId: h.row, propertyId: h.status, value: 'x' })).rejects.toThrow(/preview/)
  })

  it('classifies a trigger on a text property as a property automation', async () => {
    const h = await boot()
    const agent = await h.space.upsertAgent({
      spaceId: h.spaceId, name: 'A', duty: '', instructions: '', modelId: 'orsus/default', toolPreset: 'read',
      mayOwnTasks: false, avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    await h.space.addTrigger(h.spaceId, h.database, h.note, agent.id)
    const port = createSpacePort(h.space)
    expect(port.legacyTriggers()[0]?.kind).toBe('space-property-automation')
  })

  it('denies an external action when ctx.autonomy is not available', async () => {
    const h = await boot()
    h.ctx.provide('a2aPeers', { sendMessage: () => Promise.resolve({ task: { id: 'task-1' } }) })
    await h.automations.create({
      scopePage: h.database, authorizer: 'owner', name: 'Ungated', enabled: true, trigger: { kind: 'record.created' },
      actions: [{ kind: 'a2a-call', peer: 'analyst', text: 'summarize', actor: ResidentId('resident-ada') }],
    }, { principal: 'owner', approveExternal: true })
    const run = await h.automations.ingest({
      id: 'e-deny', kind: 'record.created', pageId: h.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    expect(run[0]?.receipts[0]).toMatchObject({ status: 'denied', detail: 'ctx.autonomy is not available' })
  })

  it('calls an allowlisted host and refuses every host when the allowlist is empty', async () => {
    const fetch = vi.fn((_input: URL | string, _init?: RequestInit) => Promise.resolve(new Response('pong', { status: 200 })))
    vi.stubGlobal('fetch', fetch)
    try {
      const open = await boot({ config: { httpAllowedHosts: ['example.com'], httpCredentialRef: 'hook' } })
      open.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
      open.ctx.provide('credentials', {
        resolve: () => Promise.resolve({ value: 'secret-token' }),
      } as never)
      await open.automations.create({
        scopePage: open.database, authorizer: 'owner', name: 'Hook', enabled: true, trigger: { kind: 'record.created' },
        actions: [{ kind: 'http', method: 'POST', url: 'https://example.com/hook', body: 'ping' }],
      }, { principal: 'owner', approveExternal: true })
      const sent = await open.automations.ingest({
        id: 'e-http', kind: 'record.created', pageId: open.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
      })
      expect(sent[0]?.receipts[0]).toMatchObject({ status: 'done', detail: 'HTTP 200 pong' })
      const init = fetch.mock.calls[0]?.[1]
      expect(init?.headers).toMatchObject({ authorization: 'Bearer secret-token' })
      expect(init?.redirect).toBe('error')

      const closed = await boot()
      closed.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
      await closed.automations.create({
        scopePage: closed.database, authorizer: 'owner', name: 'Closed', enabled: true, trigger: { kind: 'record.created' },
        actions: [{ kind: 'http', method: 'GET', url: 'https://example.com/hook' }],
      }, { principal: 'owner', approveExternal: true })
      const blocked = await closed.automations.ingest({
        id: 'e-blocked', kind: 'record.created', pageId: closed.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
      })
      expect(blocked[0]?.receipts[0]?.detail).toContain('not on the HTTP allowlist')

      const unsigned = await boot({ config: { httpAllowedHosts: ['example.com'], httpCredentialRef: 'hook' } })
      unsigned.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
      await unsigned.automations.create({
        scopePage: unsigned.database, authorizer: 'owner', name: 'Unsigned', enabled: true, trigger: { kind: 'record.created' },
        actions: [{ kind: 'http', method: 'POST', url: 'https://example.com/hook', body: 'ping' }],
      }, { principal: 'owner', approveExternal: true })
      const noSecret = await unsigned.automations.ingest({
        id: 'e-secret', kind: 'record.created', pageId: unsigned.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
      })
      expect(noSecret[0]?.receipts[0]?.detail).toContain('credential is not available')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects saving an mcp-call without ctx.tools and runs one when the tool is registered', async () => {
    const missing = await boot()
    await expect(missing.automations.create({
      scopePage: missing.database, authorizer: 'owner', name: 'Tool', enabled: true, trigger: { kind: 'record.created' },
      actions: [{ kind: 'mcp-call', server: 'docs', tool: 'search', args: { q: 'a' } }],
    }, { principal: 'owner', approveExternal: true })).rejects.toMatchObject({
      name: 'AutomationServiceUnavailable', code: 'service-unavailable', actionKind: 'mcp-call', service: 'tools',
    })
    expect(missing.automations.list(missing.database)).toEqual([])

    const names: string[] = []
    const present = await boot()
    present.ctx.provide('autonomy', new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true))
    present.ctx.provide('tools', {
      execute: (input: { name: string }) => {
        names.push(input.name)
        return Promise.resolve({ isError: false, content: [{ type: 'text', text: 'found' }] })
      },
    } as never)
    await present.automations.create({
      scopePage: present.database, authorizer: 'owner', name: 'Tool', enabled: true, trigger: { kind: 'record.created' },
      actions: [{ kind: 'mcp-call', server: 'docs', tool: 'search', args: { q: 'a' } }],
    }, { principal: 'owner', approveExternal: true })
    const ran = await present.automations.ingest({
      id: 'e-mcp-ok', kind: 'record.created', pageId: present.row, actor: 'owner', at: START.getTime(), trust: 'internal', data: {},
    })
    expect(ran[0]?.receipts[0]).toMatchObject({ status: 'done', detail: 'found' })
    expect(names).toEqual(['mcp__docs__search'])
  })
})

describe('schedule reminders', () => {
  const delivery = {
    id: 'schedule-1', sessionId: 'session-1', title: 'Weekly check-in', prompt: 'Share your update', scheduledAt: '2026-11-16T01:00:00.000Z',
    deliveredAt: '2026-11-16T01:00:02.000Z', messageId: 'message-1', reminder: { from: 'ada', to: ['bob', 'cy'] },
  } as never

  it('posts one Inbox reminder to the participants of a delivered task', async () => {
    const t = await boot()
    t.ctx.emit('schedule/reminder-delivered', delivery)
    await vi.waitFor(() => { expect(t.inbox.items.size).toBe(1) })
    expect([...t.inbox.items.values()][0]).toMatchObject({
      kind: 'reminder', to: ['bob', 'cy'], from: { kind: 'human', principal: 'ada' }, title: 'Weekly check-in', body: 'Share your update',
      basis: { trigger: 'schedule:schedule-1:2026-11-16T01:00:00.000Z' },
    })
  })

  it('logs a refused post and keeps serving', async () => {
    const t = await boot()
    t.inbox.failPost = new Error('inbox closed')
    t.ctx.emit('schedule/reminder-delivered', delivery)
    await vi.waitFor(() => { expect(t.reported).toHaveLength(1) })
  })
})

describe('webhook and OneBot v11 HTTP routes', () => {
  it('starts rules on records of another owner and on group messages their authorizer may read', async () => {
    const t = await boot({ prefix: 'src' })
    const base = { scopePage: t.spaceId, authorizer: 'owner', enabled: true, actions: [{ kind: 'notify' as const, to: ['owner'], text: 'Look' }] }
    await t.automations.create({
      ...base, name: 'Done', trigger: { kind: 'record.status.changed', to: 'done' },
      conditions: { kind: 'property', propertyId: '$title', op: 'contains', value: 'notes' },
    }, { principal: 'owner' })
    await t.automations.create({ ...base, name: 'Asked', trigger: { kind: 'chat.message', channel: 'Launch' } }, { principal: 'owner' })
    const task = {
      id: 'task:1', spaceId: t.spaceId, parentId: null, title: 'Write the notes', status: 'done', assignee: null, dueAt: null,
      labels: [], creator: 'owner', properties: {},
    }
    const change = {
      kind: 'record.status.changed' as const, pageId: 'task:1', actor: 'owner', at: 1, trust: 'internal' as const, data: { from: 'todo', to: 'done' },
    }
    // Nobody owns the record yet, so no rule is asked.
    expect(await t.automations.ingest({ ...change, id: 'e0' })).toEqual([])
    const detach = t.automations.attachRecords({ record: id => id === task.id ? task : undefined, dueRecords: () => [] })
    expect(await t.automations.ingest({ ...change, id: 'e1' })).toMatchObject([{ outcome: 'succeeded' }])
    // A rule written for pages has nothing to change on a task; that is no failure.
    const pages = await t.automations.create({
      ...base, name: 'Assigned', trigger: { kind: 'record.status.changed', to: 'done' }, actions: [{ kind: 'assign', agentId: 'ada' }],
    }, { principal: 'owner' })
    expect((await t.automations.ingest({ ...change, id: 'e1b' })).find(run => run.ruleId === pages.id)).toMatchObject({
      outcome: 'skipped', receipts: [{ kind: 'assign', status: 'skipped' }],
    })
    await t.automations.remove(pages.id, { principal: 'owner' })
    detach()
    expect(await t.automations.ingest({ ...change, id: 'e2' })).toEqual([])

    const message = { groupId: 'g1', groupName: 'Launch', authorId: 'bo', text: 'Ship it?', at: 1 }
    t.ctx.emit('space/group-message', { ...message, messageId: 'm1', memberIds: ['bo'] })
    t.ctx.emit('space/group-message', { ...message, messageId: 'm2', memberIds: ['bo', 'owner'] })
    await runs(t.automations, 4)
    expect(t.automations.runs().map(run => run.eventId).toSorted()).toEqual(['e1', 'e1b', 'e1b', 'message:m2'])
  })

  it('starts the rules of one Space with a secret that a member creates, and with a signed OneBot message', async () => {
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    const t = await boot({ prefix: 'hook' })
    const records = new Map<string, unknown>()
    t.ctx.provide('credentials' as never, {
      readRecord: (key: string) => Promise.resolve(records.get(key)),
      modifyRecord: async (key: string, change: (current: unknown) => Promise<unknown>) => {
        records.set(key, await change(records.get(key)))
      },
    } as never)
    t.ctx.provide('webServer' as never, {
      register(route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    } as never)
    await vi.waitFor(() => { expect(routes.has('/api/automations/onebot')).toBe(true) })
    const post = async (path: string, url: string, body: string, headers: Record<string, string>) => {
      let status = 0
      const req = { method: 'POST', url, headers, async *[Symbol.asyncIterator]() { yield Buffer.from(body, 'utf8') } }
      await routes.get(path)!(req, { writeHead(code: number) { status = code }, end() {} })
      return status
    }
    const role = vi.spyOn(t.ctx.spaceRegistry, 'listMembers')
    const as = (name: string) => role.mockReturnValue([{ principalId: 'owner', role: name }] as never)

    as('viewer')
    await expect(t.automations.webhookSecret(t.spaceId, { principal: 'owner' })).rejects.toThrow(/only a member/)
    as('member')
    const secret = await t.automations.webhookSecret(t.spaceId, { principal: 'owner' })
    expect(secret).toMatch(/^orsus-hook\./)
    // It is shown once; a member who asks again learns nothing and cannot lock out its callers.
    expect(await t.automations.webhookSecret(t.spaceId, { principal: 'owner' })).toBeUndefined()
    await expect(t.automations.webhookSecret(t.spaceId, { principal: 'owner' }, true)).rejects.toThrow(/only a manager/)

    const hook = (given: string) => post('/api/automations/webhooks', '/api/automations/webhooks/deploy', '{}', { 'x-orsus-webhook-secret': given })
    expect(await hook(secret!)).toBe(200)
    expect(await hook(`${secret!}x`)).toBe(401)
    expect(await hook(`orsus-hook.${Buffer.from('elsewhere').toString('base64url')}.abc`)).toBe(401)

    const message = JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 1, user_id: 2, raw_message: 'hi' })
    const signed = (key: string) => post('/api/automations/onebot', '/api/automations/onebot', message, {
      'x-signature': `sha1=${createHmac('sha1', key).update(message).digest('hex')}`,
    })
    expect(await signed(secret!)).toBe(200)
    expect(await signed('another key')).toBe(401)
    expect(await post('/api/automations/onebot', '/api/automations/onebot', message, {})).toBe(401)

    as('owner')
    const next = await t.automations.webhookSecret(t.spaceId, { principal: 'owner' }, true)
    expect(await hook(secret!)).toBe(401)
    expect(await hook(next!)).toBe(200)
    role.mockRestore()
  })

  it('registers /api/automations/webhooks/:hook and /api/automations/onebot on ctx.webServer and ingests events', async () => {
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    const t = await boot({ secrets: ['top-secret-value-1'], config: {} })
    t.ctx.provide('webServer' as never, {
      register(route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    } as never)
    await vi.waitFor(() => { expect(routes.has('/api/automations/webhooks')).toBe(true) })
    expect(routes.has('/api/automations/onebot')).toBe(true)

    await t.automations.create({
      scopePage: t.database, authorizer: 'owner', name: 'Deploy hook', trigger: { kind: 'webhook', hook: 'deploy' },
      actions: [{ kind: 'notify', to: ['bob'], text: 'deployed' }], enabled: true,
    }, { principal: 'owner' })
    await t.automations.create({
      scopePage: t.database, authorizer: 'owner', name: 'QQ alert', trigger: { kind: 'chat.message', channel: 'qq:group:9988' },
      actions: [{ kind: 'notify', to: ['bob'], text: 'qq msg' }], enabled: true,
    }, { principal: 'owner' })

    const invoke = async (path: string, url: string, body: string, headers: Record<string, string> = {}) => {
      let status = 0
      let text = ''
      const req = {
        method: 'POST',
        url,
        headers,
        async *[Symbol.asyncIterator]() { yield Buffer.from(body, 'utf8') },
      }
      const res = {
        writeHead(code: number) { status = code },
        end(chunk?: string) { text = chunk ?? '' },
      }
      await routes.get(path)!(req, res)
      return { status, body: JSON.parse(text) as Record<string, unknown> }
    }

    // Wrong secret returns 401.
    expect((await invoke('/api/automations/webhooks', '/api/automations/webhooks/deploy', '{}', { 'x-orsus-webhook-secret': 'nope' })).status).toBe(401)
    // A page of another Space is outside the secret, and the Space-wide form reaches the Space's own rules.
    expect((await invoke('/api/automations/webhooks', '/api/automations/webhooks/deploy', JSON.stringify({ scopePage: 'another-space' }), { authorization: 'Bearer top-secret-value-1' })).status).toBe(403)
    expect(await invoke('/api/automations/webhooks', '/api/automations/webhooks/deploy', '{}', { authorization: 'Bearer top-secret-value-1' })).toMatchObject({ status: 200, body: { runs: 1 } })
    // Valid webhook ingests and fires rule.
    const hookRes = await invoke('/api/automations/webhooks', '/api/automations/webhooks/deploy', JSON.stringify({ scopePage: t.database, text: 'v1.2' }), { authorization: 'Bearer top-secret-value-1' })
    expect(hookRes).toMatchObject({ status: 200, body: { ok: true, hook: 'deploy', runs: 1 } })
    // OneBot v11 message event ingests into chat.message rule.
    const obRes = await invoke('/api/automations/onebot', '/api/automations/onebot', JSON.stringify({
      post_type: 'message', message_type: 'group', group_id: 9988, user_id: 12345, message_id: 77,
      raw_message: 'hello bot', sender: { nickname: 'Alice' }, scopePage: t.database,
    }), { 'x-orsus-webhook-secret': 'top-secret-value-1' })
    expect(obRes).toMatchObject({ status: 200, body: { ok: true, runs: 1 } })
    // OneBot heartbeat is ignored cleanly.
    const hbRes = await invoke('/api/automations/onebot', '/api/automations/onebot', JSON.stringify({ post_type: 'meta_event' }), { 'x-orsus-webhook-secret': 'top-secret-value-1' })
    expect(hbRes).toMatchObject({ status: 200, body: { ok: true, ignored: true } })
  })

  it('refuses other methods, oversized or unreadable bodies, bad hook names, and non-object OneBot JSON', async () => {
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    const t = await boot({ secrets: ['top-secret-value-1'], config: { httpMaxBodyBytes: 16 } })
    t.ctx.provide('webServer' as never, {
      register(route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    } as never)
    await vi.waitFor(() => { expect(routes.has('/api/automations/onebot')).toBe(true) })
    const invoke = async (path: string, url: string, chunks: () => AsyncGenerator<Buffer>, method = 'POST') => {
      let status = 0
      let text = ''
      const req = { method, url, headers: { authorization: 'Bearer top-secret-value-1' }, [Symbol.asyncIterator]: chunks }
      const res = { writeHead(code: number) { status = code }, end(chunk?: string) { text = chunk ?? '' } }
      await routes.get(path)!(req, res)
      return { status, error: (JSON.parse(text) as { error?: string }).error }
    }
    const body = (text: string) => async function* () { yield Buffer.from(text, 'utf8') }
    const hook = '/api/automations/webhooks'
    expect(await invoke(hook, `${hook}/deploy`, body('{}'), 'GET')).toEqual({ status: 405, error: 'method-not-allowed' })
    expect(await invoke(hook, `${hook}/deploy`, body('x'.repeat(32)))).toEqual({ status: 413, error: 'invalid-body' })
    expect(await invoke(hook, `${hook}/deploy`, () => (async function* () { await Promise.resolve(); throw new Error('socket reset') })())).toEqual({ status: 400, error: 'invalid-body' })
    expect(await invoke(hook, `${hook}/`, body('{}'))).toEqual({ status: 400, error: 'invalid-hook' })
    expect(await invoke(hook, `${hook}/a%2Fb`, body('{}'))).toEqual({ status: 400, error: 'invalid-hook' })
    expect(await invoke('/api/automations/onebot', '/api/automations/onebot', body('{}'), 'PUT')).toEqual({ status: 405, error: 'method-not-allowed' })
    expect(await invoke('/api/automations/onebot', '/api/automations/onebot', body('x'.repeat(32)))).toEqual({ status: 413, error: 'invalid-body' })
    expect(await invoke('/api/automations/onebot', '/api/automations/onebot', body('[]'))).toEqual({ status: 400, error: 'invalid-json' })
    expect(await invoke('/api/automations/onebot', '/api/automations/onebot', body('{oops'))).toEqual({ status: 400, error: 'invalid-json' })
  })

  it('refuses every webhook call while no secret is configured, and a secret without a Space', async () => {
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    const t = await boot()
    t.ctx.provide('webServer' as never, {
      register(route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    } as never)
    await vi.waitFor(() => { expect(routes.has('/api/automations/onebot')).toBe(true) })
    for (const path of ['/api/automations/webhooks', '/api/automations/onebot']) {
      let status = 0
      await routes.get(path)!({ method: 'POST', url: `${path}/x`, headers: {} }, { writeHead(code: number) { status = code }, end() {} })
      expect(status).toBe(401)
    }
    await expect(boot({ config: { webhookSecret: 'old-style' }, prefix: 'old' })).rejects.toThrow(/webhookSecrets/)
  })

  it('supports Space-wide automation rules scoped to spaceId and rejects non-members', async () => {
    const t = await boot({ prefix: 'space-wide' })
    const rule = await t.automations.create({
      scopePage: t.spaceId,
      authorizer: 'owner',
      name: 'Space digest',
      trigger: { kind: 'schedule', weekly: { days: [0, 1, 2, 3, 4, 5, 6], minute: 540 }, utcOffsetMinutes: 0 },
      actions: [{ kind: 'notify', to: ['owner'], text: 'Space digest ready' }],
      enabled: true,
    }, { principal: 'owner' })
    const run = await t.automations.runNow(rule.id, { principal: 'owner' }, rule.revision)
    expect(run.outcome).toBe('succeeded')
    expect(run.receipts[0]).toMatchObject({ kind: 'notify', status: 'done' })

    // Space-wide rule also matches page events inside that Space.
    const pageRule = await t.automations.create({
      scopePage: t.spaceId,
      authorizer: 'owner',
      name: 'Watch any page',
      trigger: { kind: 'record.created' },
      actions: [{ kind: 'notify', to: ['owner'], text: 'New page in Space' }],
      enabled: true,
    }, { principal: 'owner' })
    const testRes = t.automations.test(pageRule.id, {
      id: 'evt-1', kind: 'record.created', actor: 'owner', at: START.getTime(), trust: 'internal', pageId: t.row, data: {},
    })
    expect(testRes.matched).toBe(true)

    // Non-member cannot create a Space-wide rule.
    await expect(t.automations.create({
      scopePage: t.spaceId,
      authorizer: 'stranger',
      name: 'Unauthorized',
      trigger: { kind: 'schedule', everyMinutes: 15 },
      actions: [{ kind: 'notify', to: ['stranger'], text: 'nope' }],
      enabled: true,
    }, { principal: 'stranger' })).rejects.toThrow(/no write access/i)
  })
})

describe('scheduleTimeZone', () => {
  const trigger = { kind: 'schedule', weekly: { days: [1], minute: 540 } } as const

  it('stores the Host system zone when the config names none', async () => {
    const h = await boot({ config: { scheduleTimeZone: '' } })
    const rule = await h.automations.create(
      { scopePage: h.database, authorizer: 'owner', name: 'Daily', trigger, actions: [{ kind: 'notify', to: ['owner'], text: 'x' }] },
      { principal: 'owner' },
    )
    expect(rule.trigger).toHaveProperty('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it('fails to load for a zone the runtime does not know', async () => {
    await expect(boot({ config: { scheduleTimeZone: 'Mars/Olympus' } })).rejects.toThrow('not a known IANA time zone')
  })
})
