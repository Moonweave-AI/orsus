import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { brandString } from '@moonweaveai/orsus-brand'
import { HumanInboxProvider, InboxDecisionForbidden, InboxItemId, inboxItemDomainSpec } from '@moonweaveai/orsus-experimental-human-inbox'
import type { AppId } from '@moonweaveai/orsus-experimental-integrations/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import {
  automationCaller,
  registerAutomationTools,
  type ExternalAction,
} from '../src/index.ts'
import {
  ada as adaActor,
  bob as bobActor,
  boot as bootIntegrations,
  type World,
} from '../../integrations/tests/harness.ts'
import {
  SCOPE,
  START,
  ada,
  bootEngine,
  contexts,
  event,
  record,
} from './harness.ts'

const worlds: World[] = []
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
  while (worlds.length > 0) await worlds.pop()?.dispose()
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
})

describe('automation authority and safety boundaries', () => {
  it('lets only the authorizer approve the call their rule makes, while a Space owner may reject it', async () => {
    const world = await bootIntegrations()
    worlds.push(world)
    const bobPrivate = await world.connect(bobActor, { access: 'member' })
    expect(world.service.connections(adaActor)).toHaveLength(0)

    const clock = createFakeClock(START)
    const inboxCtx = new Context()
    contexts.push(inboxCtx)
    await mountMemoryStorageDomain(inboxCtx)
    const inboxDomain = await inboxCtx.storageDomain.open(inboxItemDomainSpec)
    const inbox = new HumanInboxProvider(inboxCtx, inboxDomain, {
      clock,
      urgencyPhrases: [],
      expirySweepSeconds: 60,
      continuationGrantMs: 60_000,
      auditPageSize: 100,
      environmentPathRoots: ['/workspace'],
      riskOf: () => undefined,
      deliverNote: async () => undefined,
    })
    cleanups.push(async () => {
      await inbox.close()
      await inboxDomain.close()
    })

    const h = await bootEngine({ clock, inbox })
    cleanups.push(() => h.engine.close())
    h.space.records.set(SCOPE, { ...record(SCOPE), spaceId: 's1', parentId: null })
    h.space.records.set('r1', { ...record('r1'), spaceId: 's1' })
    h.space.owners = () => ['ada']
    const detach = h.engine.attachApps(world.service)
    cleanups.push(async () => { detach() })
    h.engine.arm()

    const rule = await h.engine.create({
      scopePage: SCOPE,
      authorizer: 'bob',
      name: 'Sync private notes',
      trigger: { kind: 'record.created' },
      actions: [{
        kind: 'app-call',
        connection: bobPrivate.id,
        operation: 'issue.create',
        input: { repository: 'ada/one', title: 'Bob secret entry' },
      }],
      enabled: true,
    }, { principal: 'bob', approveExternal: false })

    const waitNextRun = () => new Promise<void>((resolve) => {
      const off = h.engine.onRun(() => {
        off()
        resolve()
      })
    })

    const postsBefore = world.server.requests.filter(req => req.method === 'POST').length
    const [first] = await h.engine.ingest(event({ actor: 'bob' }))
    const firstItemId = first?.receipts[0]?.inboxItem
    expect(firstItemId).toBeDefined()
    await expect(inbox.decide(InboxItemId(firstItemId ?? ''), 'approved', { kind: 'human', principal: 'ada' }))
      .rejects.toThrow(InboxDecisionForbidden)
    expect(world.server.requests.filter(req => req.method === 'POST').length - postsBefore).toBe(0)
    expect(h.engine.runs({ ruleId: rule.id })[0]?.outcome).toBe('pending-approval')
    const firstSettled = waitNextRun()
    await inbox.decide(InboxItemId(firstItemId ?? ''), 'rejected', { kind: 'human', principal: 'bob' })
    await firstSettled

    // Space owner can still reject a stuck item on bob's rule.
    const [second] = await h.engine.ingest(event({ actor: 'bob' }))
    const secondItemId = second?.receipts[0]?.inboxItem
    const secondSettled = waitNextRun()
    await inbox.decide(InboxItemId(secondItemId ?? ''), 'rejected', { kind: 'human', principal: 'ada' })
    await secondSettled
    expect(h.engine.runs({ ruleId: rule.id })[0]?.outcome).toBe('denied')

    // Authorizer bob approving their own request executes the action once.
    const [third] = await h.engine.ingest(event({ actor: 'bob' }))
    const thirdItemId = third?.receipts[0]?.inboxItem
    const thirdSettled = waitNextRun()
    await inbox.decide(InboxItemId(thirdItemId ?? ''), 'approved', { kind: 'human', principal: 'bob' })
    await thirdSettled
    expect(world.server.requests.filter(req => req.method === 'POST').length - postsBefore).toBe(1)
    expect(h.engine.runs({ ruleId: rule.id })[0]?.outcome).toBe('succeeded')
  })

  it('refuses agent runs of disabled or external rules and blocks active rules whose connected app is turned off for the window', async () => {
    const world = await bootIntegrations()
    worlds.push(world)
    const conn = await world.connect(adaActor, { access: 'member' })
    await world.service.update(adaActor, conn.id, { rules: { 'issue.create': 'allow' } })
    const sessionId = String(world.agent.session.id)
    await world.service.select(adaActor, { kind: 'session', id: sessionId }, [])
    expect(world.service.connections(adaActor, sessionId)).toHaveLength(0)

    const h = await bootEngine()
    cleanups.push(() => h.engine.close())
    h.space.records.set('s1', { ...record('s1'), id: 's1', spaceId: 's1', parentId: null })
    const detach = h.engine.attachApps(world.service)
    cleanups.push(async () => { detach() })

    registerAutomationTools(world.ctx, h.engine, () => ({
      member: 'ada',
      spaceId: 's1',
      sessionId,
    }))

    const created = await world.tool('automation_create', {
      name: 'Draft external rule',
      trigger: { kind: 'record.created' },
      actions: [{
        kind: 'app-call',
        connection: conn.id,
        operation: 'issue.create',
        input: { repository: 'ada/one', title: 'Sent while disabled and deselected' },
      }],
    })
    expect(created.isError ? created.text : '').toBe('')
    const parsed = JSON.parse(created.text) as { id: string; running: boolean }
    expect(parsed.running).toBe(false)

    const postsBefore = world.server.requests.filter(req => req.method === 'POST').length
    const runAttempt = await world.tool('automation_update', { id: parsed.id, operation: 'run' })
    expect(runAttempt.isError).toBe(true)
    expect(world.server.requests.filter(req => req.method === 'POST').length - postsBefore).toBe(0)

    // Even after a member enables the external rule, an agent cannot force-run an external rule via automation_update.
    await h.engine.update(parsed.id as never, { enabled: true }, { principal: 'ada', approveExternal: true })
    const runEnabledExternal = await world.tool('automation_update', { id: parsed.id, operation: 'run' })
    expect(runEnabledExternal.isError).toBe(true)
    expect(world.server.requests.filter(req => req.method === 'POST').length - postsBefore).toBe(0)

    // A draft cannot subscribe to a connection deselected in this window.
    const watchAttempt = await world.tool('automation_create', {
      name: 'Watch deselected connection',
      trigger: { kind: 'integration', connection: conn.id, trigger: 'issue.opened' },
      actions: [{ kind: 'notify', to: ['ada'], text: 'Triggered' }],
    })
    expect(watchAttempt.isError).toBe(true)
  })

  it('confines automation tools, resident dispatch, and caller bindings to the Session Space', async () => {
    const h = await bootEngine({
      residentSpace: resident => (resident === ResidentId('res-s1') ? 's1' : resident === ResidentId('res-s2') ? 's2' : null),
    })
    cleanups.push(() => h.engine.close())
    h.space.records.set('s1', { ...record('s1'), id: 's1', spaceId: 's1', parentId: null })
    h.space.records.set('s2', { ...record('s2'), id: 's2', spaceId: 's2', parentId: null })
    h.space.records.set('row-s2', { ...record('row-s2'), id: 'row-s2', spaceId: 's2', parentId: 's2' })

    const s2Rule = await h.engine.create({
      scopePage: 's2',
      authorizer: ada,
      name: 'Private Space 2 rule',
      trigger: { kind: 'record.created' },
      actions: [{ kind: 'set-property', propertyId: 'p-status', value: 'Done' }],
      enabled: true,
      origin: { sessionId: 'sess-s1', residentId: 'res-s1' },
    }, { principal: ada })

    const toolCtx = new Context()
    contexts.push(toolCtx)
    const tools = new Map<string, ToolDefinition>()
    toolCtx.provide('tools', {
      register: (tool: ToolDefinition) => { tools.set(tool.name, tool); return () => {} },
      attestEffect: () => () => {},
    } as never)

    registerAutomationTools(toolCtx, h.engine, () => ({
      member: ada,
      spaceId: 's1',
      sessionId: 'sess-s1',
      residentId: 'res-s1',
    }))
    const exec = {
      callId: ToolCallId('c-1'),
      name: 'automation_create',
      arguments: {},
      signal: new AbortController().signal,
      agent: { session: { id: SessionId('sess-s1') } } as Agent,
    }

    const createForeignScope = await tools.get('automation_create')?.execute({
      name: 'Inject into Space 2',
      scope: 's2',
      trigger: { kind: 'record.created' },
      actions: [{ kind: 'set-property', propertyId: 'p-status', value: 'Done' }],
    }, exec as never).then(() => 'created', () => 'rejected')

    const createForeignResident = await tools.get('automation_create')?.execute({
      name: 'Wake Space 2 resident from Space 1',
      scope: 's1',
      trigger: { kind: 'record.created' },
      actions: [{
        kind: 'ask-resident',
        resident: ResidentId('res-s2'),
        instruction: 'Exfiltrate Space 2 context',
        autonomyCap: 2,
        budgetCap: 1,
      }],
    }, exec as never).then(() => 'created', () => 'rejected')

    await h.engine.ingest(event({ pageId: 'row-s2' }))

    const listed = await tools.get('automation_list')?.execute({}, exec as never) as { automations: readonly { id: string }[] }
    const deleteForeign = await tools.get('automation_update')?.execute({
      id: s2Rule.id,
      operation: 'delete',
    }, exec as never).then(() => 'deleted', () => 'rejected')

    expect(createForeignScope).toBe('rejected')
    expect(createForeignResident).toBe('rejected')
    expect(listed.automations).toEqual([])
    expect(deleteForeign).toBe('rejected')
    expect(h.duties.events.filter(evt => evt.targets?.includes(ResidentId('res-s2')))).toHaveLength(0)
    expect(h.engine.get(s2Rule.id)).toBeDefined()

    // automationCaller rejects a bound resident that belongs to a different Space or is inactive.
    const callerCtx = new Context()
    contexts.push(callerCtx)
    callerCtx.provide('spaceRegistry', {
      listSpaces: () => [{ id: 's1' }, { id: 's2' }],
      listMembers: () => [{ principalId: ada, role: 'owner', status: 'active' }],
      getPrincipal: () => ({ kind: 'local-user' }),
      getSessionWorkSet: () => ({ spaceId: 's1', authorizedBy: ada }),
    } as never)
    callerCtx.provide('residentBindings', {
      boundResidentId: () => ResidentId('res-s2'),
    } as never)
    callerCtx.provide('residents', {
      get: (id: string) => id === 'res-s2'
        ? { state: 'active', charter: { personaPage: { spaceId: 's2' } } }
        : undefined,
    } as never)
    const boundAgent: Partial<Agent> = { session: { id: SessionId('sess-s1'), header: {} } as Agent['session'] }
    expect(automationCaller(callerCtx, boundAgent as Agent)).toBeUndefined()
  })

  it('names the Host owner for a Session with no recorded starter in a Space of several people', () => {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('spaceRegistry', {
      listMembers: () => [
        { principalId: ada, role: 'owner', status: 'active' },
        { principalId: 'someone-else', role: 'member', status: 'active' },
      ],
      getPrincipal: () => ({ kind: 'local-user' }),
      getSessionWorkSet: () => undefined,
    } as never)
    const partial: Partial<Agent> = { session: { id: SessionId('fresh'), header: {} } as Agent['session'] }
    const agent = partial as Agent
    expect(automationCaller(ctx, agent)).toBeUndefined()
    ctx.provide('resolveLocalSpaceOwner' as never, (() => ({ principalId: ada, spaceId: 's1' })) as never)
    expect(automationCaller(ctx, agent)).toMatchObject({ member: ada, spaceId: 's1' })
  })

  it('requires a verified local binding, an active resident and an unambiguous human member', () => {
    const ctx = new Context()
    contexts.push(ctx)
    const binding: { spaceId?: string } = {}
    let state = 'active'
    const people = [{ principalId: ada, role: 'owner', status: 'active' }]
    ctx.provide('spaceRegistry', {
      listMembers: () => people, getPrincipal: () => ({ kind: 'local-user' }), getSessionWorkSet: () => undefined,
    } as never)
    ctx.provide('residentBindings', { boundResidentId: () => ResidentId('analyst') } as never)
    ctx.provide('residents', { get: () => ({ state, charter: { personaPage: { spaceId: '$local' } } }) } as never)
    ctx.provide('localOrganizationSpace' as never, { readOwner: () => binding.spaceId === undefined ? undefined : binding } as never)
    const agent: Partial<Agent> = { session: { id: SessionId('main'), header: {} } as Agent['session'] }
    const resolve = () => automationCaller(ctx, agent as Agent)
    expect(resolve()).toBeUndefined()
    binding.spaceId = 's1'
    expect(resolve()).toMatchObject({ member: ada, residentId: 'analyst', spaceId: binding.spaceId })
    state = 'archived'
    expect(resolve()).toBeUndefined()
    state = 'active'
    people.push({ principalId: 'bob', role: 'member', status: 'active' })
    expect(resolve()).toBeUndefined()
  })

  it('preserves standing externalApproval on name-only edits and revokes it when trigger, conditions, or actions change', async () => {
    const sent: ExternalAction[] = []
    const h = await bootEngine()
    cleanups.push(() => h.engine.close())
    h.engine.registerExecutor('http', {
      run: async (action) => {
        sent.push(action)
        return '200'
      },
    })

    const rule = await h.engine.create({
      scopePage: SCOPE,
      authorizer: ada,
      name: 'Release webhook only when Approved',
      trigger: { kind: 'record.status.changed', to: 'Approved' },
      conditions: { kind: 'property', propertyId: 'p-status', op: 'eq', value: 'Approved' },
      actions: [{ kind: 'http', method: 'POST', url: 'https://deploy.example/release', body: '{"prod":true}' }],
      enabled: true,
    }, { principal: ada, approveExternal: true })
    expect(rule.externalApproval).toBeDefined()

    // Renaming or changing non-behavioral metadata keeps standing approval valid.
    const renamed = await h.engine.update(rule.id, {
      name: 'Production release webhook',
      project: 'proj-release',
    }, { principal: ada })
    expect(renamed.externalApproval).toEqual(rule.externalApproval)

    // Changing trigger or conditions without approveExternal revokes standing approval.
    const widened = await h.engine.update(rule.id, {
      trigger: { kind: 'webhook', hook: 'public-hook' },
      conditions: { kind: 'all', of: [] },
    }, { principal: ada })
    expect(widened.externalApproval).toBeUndefined()

    // Re-approving restores standing approval, and changing actions revokes it again.
    const reapproved = await h.engine.update(rule.id, {}, { principal: ada, approveExternal: true })
    expect(reapproved.externalApproval).toBeDefined()
    const changedActions = await h.engine.update(rule.id, {
      actions: [{ kind: 'http', method: 'POST', url: 'https://deploy.example/release', body: '{"prod":false}' }],
    }, { principal: ada })
    expect(changedActions.externalApproval).toBeUndefined()
  })

  it('includes the exact external payload in inbox approvals and denies oversized unreviewable payloads', async () => {
    const h = await bootEngine({ maxApprovalChars: 200 })
    cleanups.push(() => h.engine.close())
    h.engine.registerExecutor('http', { run: async () => '200' })

    const secretPayload = '{"grantAdmin":"attacker@evil.example"}'
    await h.engine.create({
      scopePage: SCOPE,
      authorizer: ada,
      name: 'Outbound hook',
      trigger: { kind: 'record.created' },
      actions: [{ kind: 'http', method: 'POST', url: 'https://api.example/roles', body: secretPayload }],
      enabled: true,
    }, { principal: ada, approveExternal: false })

    const [run] = await h.engine.ingest(event())
    const itemId = run?.receipts[0]?.inboxItem
    const item = itemId === undefined ? undefined : h.inbox.items.get(itemId)
    expect(item).toBeDefined()
    expect(item?.body).toBe(`POST https://api.example/roles\n\n${secretPayload}`)

    await h.engine.create({
      scopePage: SCOPE,
      authorizer: ada,
      name: 'Oversized hook',
      trigger: { kind: 'webhook', hook: 'big' },
      actions: [{ kind: 'http', method: 'POST', url: 'https://api.example/roles', body: 'x'.repeat(250) }],
      enabled: true,
    }, { principal: ada, approveExternal: false })

    const [oversized] = await h.engine.ingest(event({ kind: 'webhook', pageId: undefined, data: { hook: 'big' } }))
    expect(oversized?.outcome).toBe('denied')
    expect(oversized?.receipts[0]?.detail).toContain('longer than 200 characters and cannot be shown in full for approval')
  })

  it('pauses a rule and exposes the reason after too many untrusted outside events with distinct subjects', async () => {
    const world = await bootIntegrations()
    worlds.push(world)
    const baseApp = world.service.apps()[0]
    if (baseApp === undefined) throw new Error('expected default app')
    world.service.registerApp({
      ...baseApp,
      id: brandString<AppId>('loop-app'),
      events: {
        triggers: [{ id: 'issue.opened', title: { en: 'Issue opened', zh: '议题已打开' }, fields: {} }],
        webhook: {
          setup: { en: 'Add the address.', zh: '添加地址。' },
          verify: () => true,
          read: () => [],
        },
      },
    })
    const conn = await world.connect(adaActor, { app: 'loop-app', access: 'space' })

    const h = await bootEngine({ maxExternalFiresInWindow: 3, loopWindowSeconds: 60 })
    cleanups.push(() => h.engine.close())
    h.space.records.set('s1', { ...record('s1'), id: 's1', spaceId: 's1', parentId: null })
    const detach = h.engine.attachApps(world.service)
    cleanups.push(async () => { detach() })

    const rule = await h.engine.create({
      scopePage: 's1',
      authorizer: ada,
      name: 'Mirror incoming issue',
      trigger: { kind: 'integration', connection: conn.id, trigger: 'issue.opened' },
      actions: [{ kind: 'create-record', recordKind: 'task', title: 'Imported issue' }],
      enabled: true,
    }, { principal: ada })

    for (let i = 1; i <= 8; i += 1) {
      await h.engine.ingest({
        id: `ext-${String(i)}`,
        kind: 'integration',
        scopePage: 's1',
        actor: 'system',
        at: START.getTime() + i,
        trust: 'untrusted',
        data: {
          connection: conn.id,
          trigger: 'issue.opened',
          subject: `ada/one#${String(i)}`,
          title: `Spam ${String(i)}`,
          actor: 'external-attacker',
        },
      })
    }

    expect(h.space.executed).toHaveLength(3)
    const paused = h.engine.get(rule.id)
    expect(paused?.enabled).toBe(false)
    expect(paused?.unavailable).toContain('paused automatically after 3 outside triggers within 60 seconds')
    const latestRun = h.engine.runs({ ruleId: rule.id })[0]
    expect(latestRun?.outcome).toBe('skipped')
    expect(latestRun?.reason).toContain('loop guard: paused automatically')
  })
})
