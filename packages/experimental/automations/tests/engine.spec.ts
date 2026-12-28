import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  AutomationClosed, AutomationForbidden, AutomationId, AutomationInvalid, AutomationLimitExceeded, AutomationNotFound,
  AutomationRevisionConflict, AutomationRunId,
  createA2aCallExecutor, type AutomationAction, type AutomationProposalId, type AutomationRun, type ExternalExecutor,
} from '../src/index.ts'
import { ada, bootEngine, contexts, createRule, event, MINUTE, record, ruleInput, SCOPE, setStatus, START, type EngineHarness } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const http: AutomationAction = { kind: 'http', method: 'POST', url: 'https://example.com/hook', body: 'x' }
const mcp: AutomationAction = { kind: 'mcp-call', server: 's', tool: 't', args: { a: 1 } }
const a2a: AutomationAction = { kind: 'a2a-call', peer: 'analyst', text: 'summarize', actor: ResidentId('resident-ada') }
const ask: AutomationAction = { kind: 'ask-resident', resident: ResidentId('alice'), instruction: 'Please look', autonomyCap: 1, budgetCap: 5 }

function firstRun(runs: readonly AutomationRun[]): AutomationRun {
  const run = runs[0]
  if (run === undefined) throw new Error('no run')
  return run
}

function okExecutor(h: EngineHarness, detail?: string): ExternalExecutor {
  return {
    run: (action) => {
      h.executors.calls.push(action)
      return Promise.resolve(detail)
    },
  }
}

describe('rule storage', () => {
  it('enables one proposal once and remembers the decision after the rule is deleted', async () => {
    const h = await bootEngine()
    const proposal = 'space/session/assistant-seq' as AutomationProposalId
    const [rule, duplicate] = await Promise.all([
      h.engine.create(ruleInput({ enabled: true }), { principal: ada }, proposal),
      h.engine.create(ruleInput({ enabled: true }), { principal: ada }, proposal),
    ])
    expect(duplicate.id).toBe(rule.id)
    expect(h.engine.list()).toHaveLength(1)
    await h.engine.remove(rule.id, { principal: ada }, rule.revision)
    expect(h.engine.proposalDecision(proposal, ada)).toEqual({ kind: 'enabled', ruleId: rule.id })
    expect(await h.engine.discardProposal(proposal, ada)).toEqual({ kind: 'enabled', ruleId: rule.id })
    await expect(h.engine.create(ruleInput({ enabled: true }), { principal: ada }, proposal)).rejects.toBeInstanceOf(AutomationNotFound)
    expect(h.engine.list()).toHaveLength(0)
  })

  it('keeps a discarded proposal disabled even when an approval is issued later', async () => {
    const h = await bootEngine()
    const proposal = 'space/session/discarded-seq' as AutomationProposalId
    expect(await h.engine.discardProposal(proposal, ada)).toEqual({ kind: 'discarded' })
    expect(h.engine.proposalDecision(proposal, 'another-reviewer')).toBeUndefined()
    await expect(h.engine.create(ruleInput({ enabled: true }), { principal: ada }, proposal))
      .rejects.toBeInstanceOf(AutomationRevisionConflict)
    expect(h.engine.list()).toHaveLength(0)
  })

  it('creates a disabled rule by default and lists it with Space triggers adapted at read time', async () => {
    const h = await bootEngine()
    const rule = await h.engine.create(ruleInput({ enabled: undefined }), { principal: ada })
    expect(rule).toMatchObject({ id: 'id-0', revision: 1, enabled: false, conditions: { kind: 'all', of: [] } })
    h.space.legacy.push({ triggerId: 't', databasePageId: SCOPE, propertyId: 'p', agentId: 'ag', authorizedBy: ada, kind: 'space-property-automation' })
    h.space.legacy.push({ triggerId: 'u', databasePageId: 'other', propertyId: 'p', agentId: 'ag', authorizedBy: ada, kind: 'space-button' })
    expect(h.engine.list().map(view => view.id)).toEqual(['id-0', 'legacy:t', 'legacy:u'])
    expect(h.engine.list(SCOPE).map(view => view.origin.kind)).toEqual(['native', 'space-property-automation'])
    expect(h.engine.get(rule.id)?.origin).toEqual({ kind: 'native' })
    expect(h.engine.get(AutomationId('legacy:t'))?.origin).toMatchObject({ agentId: 'ag' })
    expect(h.engine.get(AutomationId('legacy:none'))).toBeUndefined()
    expect(h.engine.get(AutomationId('none'))).toBeUndefined()
  })

  it('stores, updates, validates, and clears project and notify metadata on rules', async () => {
    const h = await bootEngine()
    const created = await h.engine.create(ruleInput({ project: 'proj-alpha', notify: false }), { principal: ada })
    expect(created.project).toBe('proj-alpha')
    expect(created.notify).toBe(false)
    expect(h.engine.get(created.id)).toMatchObject({ project: 'proj-alpha', notify: false })

    // Unrelated update preserves both fields.
    const renamed = await h.engine.update(created.id, { name: 'Renamed' }, { principal: ada }, created.revision)
    expect(renamed.project).toBe('proj-alpha')
    expect(renamed.notify).toBe(false)

    // Invalid metadata fails loud without mutating the stored rule.
    await expect(h.engine.update(created.id, { project: '   ' }, { principal: ada }, renamed.revision))
      .rejects.toBeInstanceOf(AutomationInvalid)
    await expect(h.engine.update(created.id, { notify: 'no' as never }, { principal: ada }, renamed.revision))
      .rejects.toBeInstanceOf(AutomationInvalid)
    expect(h.engine.get(created.id)).toMatchObject({ project: 'proj-alpha', notify: false })

    // Explicit null clears project and notify back to absent.
    const cleared = await h.engine.update(created.id, { project: null, notify: null }, { principal: ada }, renamed.revision)
    expect(cleared).not.toHaveProperty('project')
    expect(cleared).not.toHaveProperty('notify')
  })

  it('refuses editors who are not the authorizer or cannot write the scope, and missing scope pages', async () => {
    const h = await bootEngine()
    await expect(h.engine.create(ruleInput(), { principal: 'eve' })).rejects.toBeInstanceOf(AutomationForbidden)
    h.space.denied.add(`${ada}:${SCOPE}:write`)
    await expect(h.engine.create(ruleInput(), { principal: ada })).rejects.toThrow(/no write access/)
    h.space.denied.clear()
    await expect(h.engine.create(ruleInput({ scopePage: 'nowhere' }), { principal: ada })).rejects.toThrow(/does not exist/)
    await expect(h.engine.create(ruleInput({ actions: [] }), { principal: ada })).rejects.toBeInstanceOf(AutomationInvalid)
    await expect(h.engine.create(ruleInput(), { principal: ada, approveExternal: true })).rejects.toThrow(/needs an external action/)
  })

  it('does not create a rule after scope access is revoked before commit', async () => {
    const h = await bootEngine()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const hold = async (): Promise<void> => {
      entered.resolve(undefined)
      await release.promise
    }
    // @ts-expect-error -- the type requires a synchronous callback; an async one holds the write queue until released.
    const held = h.ruleDomain.transaction(hold)
    await entered.promise
    const creating = createRule(h)
    const refused = expect(creating).rejects.toBeInstanceOf(AutomationForbidden)
    try {
      h.space.denied.add(`${ada}:${SCOPE}:write`)
    } finally {
      release.resolve(undefined)
      await held
    }
    await refused
    expect(h.engine.list()).toEqual([])
  })

  it('enforces the rule counts and rejects a blank id from the id source', async () => {
    const h = await bootEngine({ maxRules: 2, maxRulesPerScope: 1 })
    await createRule(h)
    await expect(createRule(h)).rejects.toBeInstanceOf(AutomationLimitExceeded)
    h.space.records.set('db-2', { ...record('db-2'), parentId: null })
    await createRule(h, { scopePage: 'db-2' })
    await expect(createRule(h, { scopePage: 'db-2' })).rejects.toThrow(/limit of 2/)
    const blank = await bootEngine({ ids: () => ' ' })
    await expect(createRule(blank)).rejects.toThrow(/id source/)
  })

  it('updates a rule with a new revision and keeps scope and authorizer', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const next = await h.engine.update(rule.id, { name: 'Renamed', enabled: false, conditions: { kind: 'label', mode: 'any', labels: ['x'] } }, { principal: ada })
    expect(next).toMatchObject({ name: 'Renamed', enabled: false, revision: 2, scopePage: SCOPE, authorizer: ada })
    const again = await h.engine.update(rule.id, { trigger: { kind: 'comment.created' }, actions: [{ kind: 'move', parentId: null }] }, { principal: ada })
    expect(again).toMatchObject({ revision: 3, enabled: false, trigger: { kind: 'comment.created' } })
    await expect(h.engine.update(AutomationId('none'), {}, { principal: ada })).rejects.toBeInstanceOf(AutomationNotFound)
    await expect(h.engine.update(AutomationId('legacy:t'), {}, { principal: ada })).rejects.toBeInstanceOf(AutomationNotFound)
    await expect(h.engine.update(rule.id, {}, { principal: 'eve' })).rejects.toBeInstanceOf(AutomationForbidden)
    await expect(h.engine.update(rule.id, { actions: [] }, { principal: ada })).rejects.toBeInstanceOf(AutomationInvalid)
    await expect(h.engine.update(rule.id, {}, { principal: ada, approveExternal: true })).rejects.toThrow(/needs an external action/)
  })

  it('stores a team binding, keeps it across updates, and clears it with null', async () => {
    const h = await bootEngine()
    const binding = { kind: 'team' as const, id: 'circle-1' }
    const rule = await h.engine.create(ruleInput({ binding }), { principal: ada })
    expect(rule.binding).toEqual(binding)
    expect((await h.engine.update(rule.id, { name: 'Renamed' }, { principal: ada })).binding).toEqual(binding)
    expect(await h.engine.update(rule.id, { binding: null }, { principal: ada })).not.toHaveProperty('binding')
    await expect(h.engine.update(rule.id, { binding: { kind: 'team', id: '' } }, { principal: ada }))
      .rejects.toBeInstanceOf(AutomationInvalid)
  })

  it('rejects a concurrent edit that read the same revision', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const results = await Promise.allSettled([
      h.engine.update(rule.id, { name: 'A' }, { principal: ada }),
      h.engine.update(rule.id, { name: 'B' }, { principal: ada }),
    ])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(h.engine.get(rule.id)?.revision).toBe(2)
  })

  it('refuses a stale caller revision even when no other edit is queued', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const next = await h.engine.update(rule.id, { name: 'New name' }, { principal: ada }, rule.revision)
    await expect(h.engine.update(rule.id, { name: 'Stale name' }, { principal: ada }, rule.revision))
      .rejects.toBeInstanceOf(AutomationRevisionConflict)
    expect(h.engine.get(rule.id)?.name).toBe(next.name)
  })

  it('does not apply an edit after scope write access is revoked', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const edit = h.engine.update(rule.id, { name: 'Revoked edit' }, { principal: ada }, rule.revision)
    h.space.denied.add(`${ada}:${SCOPE}:write`)
    await expect(edit).rejects.toBeInstanceOf(AutomationForbidden)
    expect(h.engine.get(rule.id)?.revision).toBe(rule.revision)
  })

  it('does not recreate a rule deleted ahead of a queued edit', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const removal = h.engine.remove(rule.id, { principal: ada }, rule.revision)
    const edit = h.engine.update(rule.id, { name: 'Removed' }, { principal: ada }, rule.revision)
    await expect(edit).rejects.toBeInstanceOf(AutomationNotFound)
    await removal
    expect(h.engine.get(rule.id)).toBeUndefined()
  })

  it('voids an approval when an external action changes and keeps it when they do not', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, { actions: [http] }, true)
    expect(rule.externalApproval).toMatchObject({ by: ada, at: START.getTime() })
    const renamed = await h.engine.update(rule.id, { name: 'Same actions' }, { principal: ada })
    expect(renamed.externalApproval?.digest).toBe(rule.externalApproval?.digest)
    const changed = await h.engine.update(rule.id, { actions: [{ ...http, url: 'https://example.com/other' }] }, { principal: ada })
    expect(changed.externalApproval).toBeUndefined()
    const approved = await h.engine.update(rule.id, {}, { principal: ada, approveExternal: true })
    expect(approved.externalApproval).toBeDefined()
    const dropped = await h.engine.update(rule.id, { actions: [setStatus] }, { principal: ada })
    expect(dropped.externalApproval).toBeUndefined()
  })

  it('preserves a concurrent edit when deletion was queued for the prior revision', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const edit = h.engine.update(rule.id, { name: 'Concurrent edit' }, { principal: ada })
    const deletion = h.engine.remove(rule.id, { principal: ada }, rule.revision)
    await expect(deletion).rejects.toBeInstanceOf(AutomationInvalid)
    const current = await edit
    expect(h.engine.get(rule.id)?.name).toBe('Concurrent edit')
    await h.engine.remove(rule.id, { principal: ada }, current.revision)
    expect(h.engine.get(rule.id)).toBeUndefined()
  })

  it('keeps the rule if scope access is revoked before the deletion transaction', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const deletion = h.engine.remove(rule.id, { principal: ada }, rule.revision)
    h.space.denied.add(`${ada}:${SCOPE}:write`)
    await expect(deletion).rejects.toBeInstanceOf(AutomationForbidden)
    expect(h.engine.get(rule.id)?.revision).toBe(rule.revision)
  })

  it('reports a concurrent deletion as missing', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const first = h.engine.remove(rule.id, { principal: ada })
    const second = h.engine.remove(rule.id, { principal: ada })
    await expect(second).rejects.toBeInstanceOf(AutomationNotFound)
    await first
  })

  it('removes a stored rule but keeps its runs', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    await h.engine.ingest(event())
    await h.engine.remove(rule.id, { principal: ada })
    expect(h.engine.get(rule.id)).toBeUndefined()
    expect(h.engine.runs()).toHaveLength(1)
    await expect(h.engine.remove(rule.id, { principal: ada })).rejects.toBeInstanceOf(AutomationNotFound)
    await expect(h.engine.remove(rule.id, { principal: 'eve' })).rejects.toBeInstanceOf(AutomationNotFound)
  })

  it('refuses every write after close', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    await h.engine.close()
    await expect(createRule(h)).rejects.toBeInstanceOf(AutomationClosed)
    await expect(h.engine.update(rule.id, {}, { principal: ada })).rejects.toBeInstanceOf(AutomationClosed)
    await expect(h.engine.remove(rule.id, { principal: ada })).rejects.toBeInstanceOf(AutomationClosed)
    await expect(h.engine.ingest(event())).rejects.toBeInstanceOf(AutomationClosed)
  })
})

describe('matching and conditions', () => {
  it('ignores disabled rules, other kinds, other parameters, and records outside the scope', async () => {
    const h = await bootEngine()
    await createRule(h, { enabled: false })
    await createRule(h, { trigger: { kind: 'record.status.changed', to: 'Done' } })
    expect(await h.engine.ingest(event())).toHaveLength(0)
    expect(await h.engine.ingest(event({ kind: 'record.status.changed', data: { to: 'Open' } }))).toHaveLength(0)
    h.space.records.set('far', { ...record('far'), parentId: 'elsewhere' })
    expect(await h.engine.ingest(event({ kind: 'record.status.changed', pageId: 'far', data: { to: 'Done' } }))).toHaveLength(0)
    expect(await h.engine.ingest(event({ kind: 'record.status.changed', data: { to: 'Done' } }))).toHaveLength(1)
  })

  it('matches a record by any ancestor, bounds the search depth, and survives a parent cycle', async () => {
    const h = await bootEngine({ maxScopeDepth: 2 })
    await createRule(h)
    h.space.records.set('mid', { ...record('mid'), parentId: SCOPE })
    h.space.records.set('deep', { ...record('deep'), parentId: 'mid' })
    h.space.records.set('deeper', { ...record('deeper'), parentId: 'deep' })
    expect(await h.engine.ingest(event({ pageId: SCOPE }))).toHaveLength(1)
    expect(await h.engine.ingest(event({ pageId: 'deep' }))).toHaveLength(1)
    expect(await h.engine.ingest(event({ pageId: 'deeper' }))).toHaveLength(0)
    h.space.records.set('a', { ...record('a'), parentId: 'b' })
    h.space.records.set('b', { ...record('b'), parentId: 'a' })
    expect(await h.engine.ingest(event({ pageId: 'a' }))).toHaveLength(0)
    expect(await h.engine.ingest(event({ pageId: 'ghost' }))).toHaveLength(0)
  })

  it('dispatches only the listed rules and skips one the caller no longer authorizes', async () => {
    const h = await bootEngine()
    const first = await createRule(h, { name: 'first' })
    const second = await createRule(h, { name: 'second' })
    expect(await h.engine.ingest(event({ id: 'e-none' }), [])).toHaveLength(0)
    const only = await h.engine.ingest(event({ id: 'e-only' }), [first.id])
    expect(only.map(run => run.ruleId)).toEqual([first.id])
    const authorize = vi.fn((id: string) => id !== second.id)
    const runs = await h.engine.ingest(event({ id: 'e-authorize' }), [first.id, second.id], authorize)
    expect(runs.map(run => run.ruleId)).toEqual([first.id])
    expect(authorize).toHaveBeenCalledTimes(2)
  })

  it('limits events without a record to their scope page', async () => {
    const h = await bootEngine()
    await createRule(h, { trigger: { kind: 'webhook', hook: 'h' }, actions: [{ kind: 'create-record', title: 'T', recordKind: 'content' }] })
    const hook = { kind: 'webhook', actor: 'system', pageId: undefined, data: { hook: 'h' } } as const
    expect(await h.engine.ingest(event({ ...hook, scopePage: 'other' }))).toHaveLength(0)
    expect(await h.engine.ingest(event({ ...hook, scopePage: SCOPE }))).toHaveLength(1)
    expect(await h.engine.ingest(event(hook))).toHaveLength(1)
  })

  it('runs only when the conditions pass and records nothing otherwise', async () => {
    const h = await bootEngine()
    await createRule(h, { conditions: { kind: 'property', propertyId: 'prio', op: 'eq', value: 'high' } })
    expect(await h.engine.ingest(event())).toHaveLength(0)
    h.space.records.set('r1', record('r1', { properties: { prio: 'high' } }))
    expect(await h.engine.ingest(event())).toHaveLength(1)
    expect(h.engine.runs()).toHaveLength(1)
  })

  it('does not run the same rule twice for the same event id', async () => {
    const h = await bootEngine()
    await createRule(h)
    const same = event({ id: 'same' })
    expect(await h.engine.ingest(same)).toHaveLength(1)
    expect(await h.engine.ingest(same)).toHaveLength(0)
    expect(h.space.executed).toHaveLength(1)
  })

  it('skips a rule that was disabled or removed while the event waited in the queue', async () => {
    const h = await bootEngine()
    const rule = await createRule(h)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    h.space.execute = async () => {
      entered.resolve(undefined)
      await release.promise
      return {}
    }
    const first = h.engine.ingest(event())
    await entered.promise
    const queued = h.engine.ingest(event())
    await h.engine.update(rule.id, { enabled: false }, { principal: ada })
    release.resolve(undefined)
    expect(await first).toHaveLength(1)
    expect(await queued).toHaveLength(0)
    await h.engine.update(rule.id, { enabled: true }, { principal: ada })
    h.space.execute = async () => {
      entered.resolve(undefined)
      await release.promise
      return {}
    }
    const third = h.engine.ingest(event())
    const fourth = h.engine.ingest(event())
    await h.engine.update(rule.id, { trigger: { kind: 'comment.created' } }, { principal: ada })
    expect(await third).toHaveLength(1)
    expect(await fourth).toHaveLength(0)
  })

  it('rejects malformed events', async () => {
    const h = await bootEngine()
    await createRule(h)
    for (const bad of [
      { id: '' }, { kind: 'bogus' }, { at: -1 }, { at: 1.5 }, { actor: '' }, { trust: 'trusted' }, { data: { a: {} } }, { pageId: '' },
    ]) {
      await expect(h.engine.ingest(event(bad as never)), JSON.stringify(bad)).rejects.toBeInstanceOf(AutomationInvalid)
    }
    await expect(h.engine.ingest({ ...event(), extra: 1 } as never)).rejects.toBeInstanceOf(AutomationInvalid)
  })
})

describe('data actions', () => {
  it('performs each data action as the authorizer and records receipts', async () => {
    const h = await bootEngine()
    await createRule(h, {
      actions: [
        setStatus,
        { kind: 'move', parentId: 'folder' },
        { kind: 'assign', agentId: 'ag-1' },
        { kind: 'create-record', title: 'Follow-up', recordKind: 'task', parentId: 'folder' },
        { kind: 'create-record', title: 'Child', recordKind: 'content' },
      ],
    })
    const run = firstRun(await h.engine.ingest(event()))
    expect(run).toMatchObject({ outcome: 'succeeded', ruleRevision: 1, pageId: 'r1', finishedAt: START.getTime() })
    expect(run.receipts.map(receipt => receipt.status)).toEqual(['done', 'done', 'done', 'done', 'done'])
    expect(run.receipts[3]?.detail).toBe('new-1')
    expect(h.space.executed.map(entry => [entry.principal, entry.operation.kind])).toEqual([
      [ada, 'set-property'], [ada, 'move'], [ada, 'assign'], [ada, 'create-record'], [ada, 'create-record'],
    ])
    expect(h.space.executed[4]?.operation).toMatchObject({ parentId: SCOPE, spaceId: 'space-1' })
    expect(h.engine.runs({ ruleId: run.ruleId })).toEqual([run])
  })

  it('stops at the first failed action and marks the rest skipped', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [setStatus, { kind: 'move', parentId: null }, { kind: 'assign', agentId: null }] })
    h.space.failNext = undefined
    const original = h.space.execute.bind(h.space)
    let calls = 0
    h.space.execute = (principal, operation) => {
      calls += 1
      return calls === 2 ? Promise.reject(new Error('space refused')) : original(principal, operation)
    }
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.outcome).toBe('partial')
    expect(run.receipts.map(receipt => receipt.status)).toEqual(['done', 'failed', 'skipped'])
    expect(run.receipts[1]?.detail).toBe('space refused')
    expect(run.receipts[2]?.detail).toBe('an earlier action did not complete')
  })

  it('reports a non-Error failure as text and a first failure as failed', async () => {
    const h = await bootEngine()
    await createRule(h)
    h.space.execute = () => Promise.reject(new Error('x'.repeat(900)))
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.outcome).toBe('failed')
    expect(run.receipts[0]?.detail).toHaveLength(500)
    await createRule(h, { name: 'second', trigger: { kind: 'comment.created' } })
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error rejection is the case under test
    h.space.execute = () => Promise.reject('plain text')
    const second = firstRun(await h.engine.ingest(event({ kind: 'comment.created' })))
    expect(second.receipts[0]?.detail).toBe('plain text')
  })

  it('denies an action when the authorizer lost write access and runs nothing after it', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [setStatus, { kind: 'move', parentId: null }] })
    h.space.denied.add(`${ada}:r1:write`)
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.outcome).toBe('denied')
    expect(run.receipts.map(receipt => receipt.status)).toEqual(['denied', 'skipped'])
    expect(h.space.executed).toHaveLength(0)
  })

  it.each([
    ['disabled', { kind: 'create-record', parentId: 'destination', title: 'T', recordKind: 'content' }],
    ['edited', { kind: 'notify', to: ['ada'], text: 'notice' }],
    ['moved', ask],
    ['revoked source', { kind: 'create-record', parentId: 'destination', title: 'T', recordKind: 'content' }],
    ['revoked scope', ask],
  ] satisfies [string, AutomationAction][])('denies the next effect when the rule or event was %s', async (change, action) => {
    const h = await bootEngine()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const execute = h.space.execute.bind(h.space)
    h.space.execute = async (...args) => {
      entered.resolve(undefined)
      await release.promise
      return await execute(...args)
    }
    h.space.records.set('destination', record('destination'))
    const rule = await createRule(h, { actions: [setStatus, action] })
    const running = h.engine.ingest(event())
    try {
      await entered.promise
      if (change === 'disabled') await h.engine.update(rule.id, { enabled: false }, { principal: ada })
      else if (change === 'edited') await h.engine.update(rule.id, { name: 'Updated' }, { principal: ada })
      else if (change === 'moved') h.space.records.set('r1', { ...record('r1'), parentId: null })
      else if (change === 'revoked source') h.space.denied.add(`${ada}:r1:read`)
      else h.space.denied.add(`${ada}:${SCOPE}:write`)
    } finally {
      release.resolve(undefined)
    }
    expect(firstRun(await running).receipts.map(receipt => receipt.status)).toEqual(['done', 'denied'])
    expect(h.space.executed).toHaveLength(1)
    expect(h.inbox.items.size).toBe(0)
    expect(h.duties.events).toEqual([])
  })

  it('denies the run when the authorizer lost read access, before any condition or action', async () => {
    const h = await bootEngine()
    await createRule(h)
    h.space.denied.add(`${ada}:*`)
    const run = firstRun(await h.engine.ingest(event()))
    expect(run).toMatchObject({ outcome: 'denied', reason: 'the authorizer no longer has access', receipts: [] })
    expect(h.space.executed).toHaveLength(0)
  })

  it('reads the scope page access for events without a record', async () => {
    const h = await bootEngine()
    await createRule(h, { trigger: { kind: 'webhook', hook: 'h' } })
    h.space.denied.add(`${ada}:${SCOPE}:read`)
    const run = firstRun(await h.engine.ingest(event({ kind: 'webhook', pageId: undefined, data: { hook: 'h' } })))
    expect(run.outcome).toBe('denied')
  })

  it('fails actions that need a record when the event has none or the record is gone', async () => {
    const h = await bootEngine()
    await createRule(h, { trigger: { kind: 'webhook', hook: 'h' } })
    const noRecord = firstRun(await h.engine.ingest(event({ kind: 'webhook', pageId: undefined, data: { hook: 'h' } })))
    expect(noRecord.receipts[0]).toMatchObject({ status: 'failed', detail: 'the event has no record' })
    await createRule(h, { name: 'two', trigger: { kind: 'comment.created' } })
    h.space.records.delete(SCOPE)
    const missing = firstRun(await h.engine.ingest(event({ kind: 'comment.created', pageId: SCOPE })))
    expect(missing.receipts[0]).toMatchObject({ status: 'failed', detail: 'the record no longer exists' })
  })

  it('fails create-record when the scope page disappeared', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [{ kind: 'create-record', title: 'T', recordKind: 'content' }] })
    h.space.records.delete(SCOPE)
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'failed', detail: 'the scope page no longer exists' })
  })

  it('omits the receipt detail when create-record returns none', async () => {
    const h = await bootEngine()
    h.space.execute = () => Promise.resolve({})
    await createRule(h, { actions: [{ kind: 'create-record', title: 'T', recordKind: 'content' }] })
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ index: 0, kind: 'create-record', status: 'done' })
  })

  it('orders rules by creation time and then by id', async () => {
    const h = await bootEngine()
    await createRule(h, { name: 'first' })
    await createRule(h, { name: 'second' })
    expect(h.engine.list().map(rule => rule.id)).toEqual(['id-0', 'id-1'])
    await h.clock.advance(1000)
    await createRule(h, { name: 'third' })
    expect(h.engine.list().map(rule => rule.id)).toEqual(['id-0', 'id-1', 'id-2'])
  })

  it('lists both Space-level rules and page-scoped rules in that Space while excluding other Spaces', async () => {
    const h = await bootEngine()
    h.space.records.set('space-1', { ...record('space-1'), spaceId: 'space-1', parentId: null, title: 'Space 1' })
    h.space.records.set('space-2', { ...record('space-2'), spaceId: 'space-2', parentId: null, title: 'Space 2' })
    h.space.records.set('db-2', { ...record('db-2'), spaceId: 'space-2', parentId: null, title: 'Tasks 2' })

    const pageRule1 = await createRule(h, { name: 'Page rule S1', scopePage: SCOPE })
    const spaceRule1 = await createRule(h, { name: 'Space rule S1', scopePage: 'space-1' })
    const pageRule2 = await createRule(h, { name: 'Page rule S2', scopePage: 'db-2' })
    const spaceRule2 = await createRule(h, { name: 'Space rule S2', scopePage: 'space-2' })

    expect(h.engine.list('space-1').map(rule => rule.id)).toEqual([pageRule1.id, spaceRule1.id])
    expect(h.engine.list('space-2').map(rule => rule.id)).toEqual([pageRule2.id, spaceRule2.id])
    expect(h.engine.list(SCOPE).map(rule => rule.id)).toEqual([pageRule1.id])
    expect(h.engine.list('db-2').map(rule => rule.id)).toEqual([pageRule2.id])
    // A page rule names the Space whose members manage it.
    expect(h.engine.get(pageRule1.id)?.spaceId).toBe('space-1')
    expect(h.engine.get(spaceRule1.id)?.spaceId).toBeUndefined()
  })

  it('bounds repeated firing for one record with a loop guard that expires', async () => {
    const h = await bootEngine({ maxFiresPerRecordInWindow: 2, loopWindowSeconds: 60 })
    await createRule(h)
    const outcomes: string[] = []
    for (let i = 0; i < 4; i += 1) outcomes.push(firstRun(await h.engine.ingest(event())).outcome)
    expect(outcomes).toEqual(['succeeded', 'succeeded', 'skipped', 'skipped'])
    expect(h.engine.runs({ limit: 1 })[0]?.reason).toMatch(/loop guard/)
    await h.clock.advance(61_000)
    expect(firstRun(await h.engine.ingest(event())).outcome).toBe('succeeded')
    expect(h.space.executed).toHaveLength(3)
  })

  it('applies the loop guard per record and per rule, and pauses a rule flooded by outside events without a record', async () => {
    const h = await bootEngine({ maxFiresPerRecordInWindow: 1 })
    await createRule(h)
    h.space.records.set('r2', record('r2'))
    expect(firstRun(await h.engine.ingest(event({ pageId: 'r1' }))).outcome).toBe('succeeded')
    expect(firstRun(await h.engine.ingest(event({ pageId: 'r2' }))).outcome).toBe('succeeded')
    const hookRule = await createRule(h, { trigger: { kind: 'webhook', hook: 'h' }, actions: [{ kind: 'create-record', title: 'T', recordKind: 'content' }] })
    const hook = { kind: 'webhook', pageId: undefined, data: { hook: 'h' } } as const
    expect(firstRun(await h.engine.ingest(event(hook))).outcome).toBe('succeeded')
    expect(firstRun(await h.engine.ingest(event(hook))).outcome).toBe('skipped')
    expect(h.engine.get(hookRule.id)).toMatchObject({ enabled: false })
    expect(h.engine.get(hookRule.id)?.unavailable).toContain('paused automatically')
    expect(await h.engine.ingest(event(hook))).toEqual([])
  })

  it('serializes runs of one scope in arrival order', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [setStatus, { kind: 'move', parentId: null }] })
    const order: string[] = []
    const original = h.space.execute.bind(h.space)
    h.space.execute = async (principal, operation) => {
      order.push(`${operation.kind}:start`)
      await Promise.resolve()
      await Promise.resolve()
      order.push(`${operation.kind}:end`)
      return await original(principal, operation)
    }
    await Promise.all([h.engine.ingest(event()), h.engine.ingest(event({ pageId: 'r1' }))])
    expect(order.slice(0, 4)).toEqual(['set-property:start', 'set-property:end', 'move:start', 'move:end'])
  })

  it('prunes the oldest finished runs beyond the retention count', async () => {
    const h = await bootEngine({ maxRunsRetained: 2, maxFiresPerRecordInWindow: 100 })
    await createRule(h)
    for (let i = 0; i < 4; i += 1) {
      await h.engine.ingest(event())
      await h.clock.advance(1000)
    }
    expect(h.engine.runs().map(run => run.eventId)).toHaveLength(2)
    expect(h.engine.runs({ limit: 1 })).toHaveLength(1)
  })

  it('notifies run listeners, reports a throwing listener, and stops after disposal', async () => {
    const h = await bootEngine()
    await createRule(h)
    const seen: string[] = []
    const stop = h.engine.onRun((change) => { seen.push(change.runId) })
    h.engine.onRun(() => { throw new Error('listener broke') })
    await h.engine.ingest(event({ id: 'e1' }))
    expect(seen).toContain('id-0:e1')
    expect(h.reported.map(error => (error as Error).message)).toContain('listener broke')
    stop()
    await h.engine.ingest(event({ id: 'e2' }))
    expect(seen.filter(item => item === 'id-0:e2')).toHaveLength(0)
  })
})

describe('notify and agent actions', () => {
  it('posts a reminder to the inbox as the authorizer', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [{ kind: 'notify', to: ['bob'], text: 'Heads up' }] })
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'done', detail: 'inbox-1 for r1' })
    expect([...h.inbox.items.values()][0]).toMatchObject({ kind: 'reminder', to: ['bob'], from: { kind: 'human', principal: ada } })
    await createRule(h, { name: 'two', trigger: { kind: 'webhook', hook: 'h' }, actions: [{ kind: 'notify', to: ['bob'], text: 'x' }] })
    const hook = firstRun(await h.engine.ingest(event({ kind: 'webhook', pageId: undefined, data: { hook: 'h' } })))
    expect(hook.receipts[0]?.detail).toBe('inbox-2')
    h.inbox.failPost = new Error('inbox closed')
    const failed = firstRun(await h.engine.ingest(event({ kind: 'webhook', pageId: undefined, data: { hook: 'h' } })))
    expect(failed.receipts[0]).toMatchObject({ status: 'failed', detail: 'inbox closed' })
  })

  describe('an agent that is busy', () => {
    const busy = { eventId: '' as never, decision: 'dropped', reason: 'concurrency-limit' } as const
    const takes = {
      eventId: '' as never, decision: 'activated', residentId: ResidentId('alice'), dutyId: 'd' as never, topicKey: 't' as never, sessionId: 's' as never,
    } as const
    const stored = (h: Awaited<ReturnType<typeof bootEngine>>, id: string) => h.runDomain.table('runs').get(id as never)

    it('gets the request as soon as it is free, while other rules go on', async () => {
      const h = await bootEngine()
      h.duties.decide = () => busy
      const asks = await createRule(h, { actions: [ask] })
      await createRule(h, { name: 'other' })
      const [waiting, other] = await h.engine.ingest(event({ id: 'e1' }))
      expect(waiting).toMatchObject({ ruleId: asks.id, outcome: 'running', receipts: [{ status: 'deferred', detail: 'agent-busy' }] })
      expect(waiting).not.toHaveProperty('finishedAt')
      expect(other?.outcome).toBe('succeeded')
      await h.clock.advance(20_000)
      expect(h.duties.events).toHaveLength(2)
      expect(stored(h, waiting!.id)?.outcome).toBe('running')
      h.duties.decide = () => takes
      await h.clock.advance(20_000)
      expect(stored(h, waiting!.id)).toMatchObject({
        outcome: 'succeeded', finishedAt: START.getTime() + 40_000, receipts: [{ status: 'delivered', detail: 'activated', sessionId: 's' }],
      })
      await h.clock.advance(60_000)
      expect(h.duties.events).toHaveLength(3)
      expect(h.reported).toEqual([])
    })

    it('is asked for the configured time only, and not at all without one', async () => {
      const h = await bootEngine({ agentWaitMinutes: 1 })
      h.duties.decide = () => busy
      await createRule(h, { actions: [ask] })
      const run = firstRun(await h.engine.ingest(event({ id: 'e1' })))
      for (let i = 0; i < 4; i += 1) await h.clock.advance(20_000)
      expect(stored(h, run.id)).toMatchObject({ outcome: 'failed', receipts: [{ status: 'dropped', detail: 'concurrency-limit' }] })
      expect(h.duties.events).toHaveLength(4)

      const never = await bootEngine({ agentWaitMinutes: 0 })
      never.duties.decide = () => busy
      await createRule(never, { actions: [ask] })
      expect(firstRun(await never.engine.ingest(event()))).toMatchObject({ outcome: 'failed', receipts: [{ status: 'dropped' }] })
    })

    it('is no longer asked after the rule changed, a newer run took over, or the service closed', async () => {
      const h = await bootEngine()
      h.duties.decide = () => busy
      const rule = await createRule(h, { actions: [ask], overlap: 'cancel' })
      const first = firstRun(await h.engine.ingest(event({ id: 'e1' })))
      const second = firstRun(await h.engine.ingest(event({ id: 'e2' })))
      await h.clock.advance(20_000)
      expect(stored(h, first.id)).toMatchObject({ outcome: 'cancelled', reason: 'cancelled by a newer run (overlap policy)' })
      expect(stored(h, second.id)?.outcome).toBe('running')
      await h.engine.update(rule.id, { name: 'renamed' }, { principal: ada })
      await h.clock.advance(20_000)
      expect(stored(h, second.id)).toMatchObject({ outcome: 'cancelled', reason: 'the rule changed while the agent was busy' })

      const third = firstRun(await h.engine.ingest(event({ id: 'e3' })))
      await h.engine.close()
      expect(stored(h, third.id)?.outcome).toBe('running')
      await h.engine.recover()
      expect(stored(h, third.id)).toMatchObject({
        outcome: 'failed', reason: 'interrupted by a restart before the run finished', receipts: [{ status: 'dropped', detail: 'concurrency-limit' }],
      })
    })
  })

  it('delivers an automation trigger to the resident and maps each admission decision', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [ask] })
    const run = firstRun(await h.engine.ingest(event({ id: 'e1', trust: 'untrusted' })))
    expect(run.receipts[0]).toMatchObject({ status: 'delivered', detail: 'activated' })
    const delivered = h.duties.events[0]
    expect(delivered).toMatchObject({
      id: 'id-0:e1:0', kind: 'automation', origin: { source: 'automations', ref: 'id-0' }, trust: 'untrusted', targets: ['alice'],
      dedupeKey: 'automation:id-0:e1:0',
      // A rule that states no permission runs as "Approve for me".
      limits: { autonomyCap: 4, budgetCap: 5, permission: 'auto' },
    })
    expect(delivered?.occurredAt.getTime()).toBe(START.getTime())
    const text = delivered?.payload[0]
    expect(text).toMatchObject({ type: 'text' })
    expect(JSON.stringify(text)).toContain('Row r1')

    const base = { eventId: delivered?.id ?? ('' as never), residentId: ResidentId('alice') }
    h.duties.decide = () => ({ ...base, decision: 'coalesced', dutyId: 'd' as never, topicKey: 't' as never, sessionId: 's' as never })
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ status: 'delivered', detail: 'coalesced' })
    h.duties.decide = () => ({ ...base, decision: 'deferred', dutyId: 'd' as never, until: new Date(0), reason: 'quiet-hours' })
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ status: 'deferred', detail: 'quiet-hours' })
    h.duties.decide = () => ({ ...base, decision: 'dropped', reason: 'cooldown' })
    const dropped = firstRun(await h.engine.ingest(event()))
    expect(dropped.receipts[0]).toMatchObject({ status: 'dropped', detail: 'cooldown' })
    expect(dropped.outcome).toBe('failed')
    h.duties.decide = () => Promise.reject(new Error('duty service down'))
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ status: 'failed', detail: 'duty service down' })
  })
})

describe('external actions', () => {
  it('passes the action resident to an a2a-call and withholds the call until approval', async () => {
    const h = await bootEngine()
    h.engine.arm()
    const actors: string[] = []
    h.engine.registerExecutor('a2a-call', createA2aCallExecutor(() => ({
      sendMessage: (_peer: string, _message: unknown, options: { actor: string }) => {
        actors.push(options.actor)
        return Promise.resolve({ task: { id: 'task-1' } })
      },
    })))
    await createRule(h, { actions: [a2a] })
    const waiting = firstRun(await h.engine.ingest(event({ actor: 'attacker', trust: 'untrusted' })))
    expect(waiting.outcome).toBe('pending-approval')
    expect(actors).toEqual([])
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(actors).toEqual(['resident-ada']) })
    expect(h.engine.runs()[0]?.receipts[0]).toMatchObject({ status: 'done', detail: 'task-1', kind: 'a2a-call' })
    await h.engine.close()
  })

  it('runs an approved action through its executor and records the approver of record', async () => {
    const h = await bootEngine()
    const contexts: unknown[] = []
    h.engine.registerExecutor('http', { run: (_action, context) => { contexts.push(context); return Promise.resolve('204') } })
    await createRule(h, { actions: [http] }, true)
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'done', detail: '204' })
    expect(contexts[0]).toMatchObject({ ruleId: 'id-0', approver: ada })
    expect(h.inbox.items.size).toBe(0)
  })

  it('records a missing executor, an executor failure, and a timeout', async () => {
    const h = await bootEngine({ externalTimeoutSeconds: 5 })
    await createRule(h, { actions: [http] }, true)
    const missing = firstRun(await h.engine.ingest(event()))
    expect(missing.receipts[0]?.status).toBe('failed')
    expect(missing.receipts[0]?.detail).toContain('No executor')
    const failing = h.engine.registerExecutor('http', { run: () => Promise.reject(new Error('503 from upstream')) })
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ status: 'failed', detail: '503 from upstream' })
    failing()
    let aborted = false
    const work = Promise.withResolvers<string>()
    h.engine.registerExecutor('http', {
      run: (_action, context) => {
        context.signal.addEventListener('abort', () => { aborted = true })
        return work.promise
      },
    })
    const pending = h.engine.ingest(event())
    await vi.waitFor(() => { expect(h.clock.pendingTimers).toBeGreaterThan(0) })
    await h.clock.advance(5000)
    const timedOut = firstRun(await pending)
    expect(timedOut.receipts[0]?.status).toBe('failed')
    expect(timedOut.receipts[0]?.detail).toContain('timed out after 5 seconds')
    expect(aborted).toBe(true)
    const closing = h.engine.close()
    try {
      await new Promise<void>((resolve, reject) => {
        setImmediate(resolve)
        void closing.then(() => { reject(new Error('executor drained before it finished')) })
      })
    } finally {
      work.resolve('late')
      await closing
    }
  })

  it('asks the authorizer for approval when no current approval exists, then runs the action once approved', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    h.engine.registerExecutor('mcp-call', okExecutor(h))
    await createRule(h, { actions: [http, { kind: 'move', parentId: null }, mcp] })
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.outcome).toBe('pending-approval')
    expect(run.finishedAt).toBeUndefined()
    expect(run.receipts.map(receipt => receipt.status)).toEqual(['pending-approval', 'done', 'pending-approval'])
    expect(h.executors.calls).toHaveLength(0)
    const item = h.inbox.items.get('inbox-1')
    expect(item?.kind).toBe('approval')
    expect(item?.to).toEqual([ada])
    expect(item?.basis.trigger).toContain('record.created')
    expect(item?.expiresAt).toBe(START.getTime() + 72 * 3_600_000)

    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.executors.calls).toHaveLength(1) })
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts[0]?.status).toBe('done') })
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'pending-approval' })
    h.inbox.settle('inbox-2', 'rejected')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('partial') })
    const final = h.engine.runs()[0]
    expect(final?.receipts.map(receipt => receipt.status)).toEqual(['done', 'done', 'denied'])
    expect(final?.finishedAt).toBeDefined()
    expect(h.runDomain.table('pending_external').size).toBe(0)
    await h.engine.close()
  })

  it('settles an approval that arrives while the triggering run is still saving its receipts', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    h.space.execute = async () => {
      entered.resolve(undefined)
      await release.promise
      return {}
    }
    await createRule(h, { actions: [http, setStatus] })
    const running = h.engine.ingest(event())
    try {
      await entered.promise
      expect(h.runDomain.table('pending_external').size).toBe(1)
      h.inbox.settle('inbox-1', 'approved')
      expect(h.executors.calls).toEqual([])
    } finally {
      release.resolve(undefined)
      await running
    }
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('succeeded') })
    expect(h.executors.calls).toEqual([http])
    await h.engine.close()
  })

  it.each(['standing', 'fresh'] as const)('rechecks write access at %s external dispatch', async (approval) => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h))
    const revoke = () => h.space.denied.add(`${ada}:r1:write`)
    if (approval === 'standing') {
      h.space.execute = () => {
        revoke()
        return Promise.resolve({})
      }
      await createRule(h, { actions: [setStatus, http] }, true)
    } else {
      await createRule(h, { actions: [http] })
    }
    await h.engine.ingest(event({ pageId: 'r1' }))
    if (approval === 'fresh') {
      revoke()
      h.inbox.settle('inbox-1', 'approved')
    }
    await vi.waitFor(() => {
      expect(h.engine.runs()[0]?.receipts.at(-1)).toMatchObject({
        status: 'denied', detail: 'the authorizer no longer has write access',
      })
    })
    expect(h.executors.calls).toEqual([])
    await h.engine.close()
  })

  it('denies an approval issued for an older enabled rule revision', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h))
    const rule = await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    await h.engine.update(rule.id, { name: 'New name' }, { principal: ada })
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('denied') })
    expect(h.executors.calls).toEqual([])
    await h.engine.close()
  })

  it.each(['edited', 'moved'] as const)('denies a standing send when its rule or record was %s', async (change) => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', okExecutor(h))
    const rule = await createRule(h, { actions: [setStatus, http] }, true)
    h.space.execute = async () => {
      if (change === 'edited') await h.engine.update(rule.id, { name: 'Updated' }, { principal: ada })
      else h.space.records.set('r1', { ...record('r1'), parentId: null })
      return {}
    }
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts.at(-1)?.status).toBe('denied')
    expect(h.executors.calls).toEqual([])
  })

  it('uses the rule scope to authorize a scheduled external dispatch without a record', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', okExecutor(h))
    await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 1 }, actions: [http] }, true)
    const run = firstRun(await h.engine.ingest(event({
      kind: 'schedule', scopePage: SCOPE, pageId: undefined, data: { rule: 'id-0' },
    })))
    expect(run.outcome).toBe('succeeded')
    expect(h.executors.calls).toEqual([http])
  })

  it('keeps separate pending approvals after recovering an interrupted send', async () => {
    const media = new MemoryStorageMedia()
    const h = await bootEngine({ media })
    h.engine.arm()
    h.engine.registerExecutor('http', {
      run: () => {
        media.failNextWrites(1)
        return Promise.resolve('sent')
      },
    })
    await createRule(h, { actions: [http, mcp] })
    await h.engine.ingest(event())
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.reported).toHaveLength(1) })
    await h.engine.close()
    await h.ruleDomain.close()
    await h.runDomain.close()
    const restarted = await bootEngine({ media, inbox: h.inbox.service })
    await restarted.engine.recover()
    expect(restarted.engine.runs()[0]?.receipts.map(receipt => receipt.status)).toEqual(['failed', 'pending-approval'])
    expect(restarted.runDomain.table('pending_external').size).toBe(1)
  })

  it('settles interrupted runs with receipts by their receipt outcome and leaves approval waits unfinished', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'asked' }))
    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    const receipt = run.receipts[0]
    if (receipt === undefined) throw new Error('no receipt')
    const table = h.runDomain.table('runs')
    await table.put(run.id, { ...run, outcome: 'running', receipts: [{ ...receipt, status: 'done' }] })
    await table.put(AutomationRunId('run-done'), {
      ...run, id: AutomationRunId('run-done'), eventId: 'other', outcome: 'running', receipts: [{ ...receipt, status: 'done' }],
    })
    await table.put(AutomationRunId('run-waiting'), {
      ...run, id: AutomationRunId('run-waiting'), eventId: 'waiting', outcome: 'running',
      receipts: [{ ...receipt, status: 'pending-approval' }],
    })
    await h.engine.recover()
    expect(h.engine.runs().find(item => item.id === 'run-waiting')?.finishedAt).toBeUndefined()
    const done = h.engine.runs().find(item => item.id === 'run-done')
    expect(done?.outcome).toBe('succeeded')
    expect(done?.finishedAt).toBeDefined()
    expect(done?.reason).toBe('interrupted by a restart before the run finished')
    await h.engine.close()
  })

  it('keeps a pending approval for restart when the service closes during inbox publication', async () => {
    const h = await bootEngine()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is restored onto its owner.
    const post = h.inbox.service.post
    vi.spyOn(h.inbox.service, 'post').mockImplementation(async (input, admit) => {
      const item = await post(input, admit)
      entered.resolve(undefined)
      await release.promise
      return item
    })
    await createRule(h, { actions: [http] })
    const running = h.engine.ingest(event())
    await entered.promise
    const closed = h.engine.close()
    release.resolve(undefined)
    await closed
    expect(firstRun(await running).outcome).toBe('pending-approval')
    expect(h.runDomain.table('pending_external').size).toBe(1)
  })

  it('reports an uncertain outcome when an aborted executor returns success', async () => {
    const h = await bootEngine()
    const entered = Promise.withResolvers<undefined>()
    h.engine.registerExecutor('http', {
      run: (_action, { signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => { resolve('sent') })
        entered.resolve(undefined)
      }),
    })
    await createRule(h, { actions: [http] }, true)
    const running = h.engine.ingest(event())
    await entered.promise
    await h.engine.close()
    expect(firstRun(await running).receipts[0]?.detail).toContain('remote outcome is uncertain')
  })

  it('does not repeat a send after its final receipt fails to commit', async () => {
    const media = new MemoryStorageMedia()
    const h = await bootEngine({ media })
    h.engine.arm()
    h.engine.registerExecutor('http', {
      run: (action) => {
        h.executors.calls.push(action)
        media.failNextWrites(1, new Error('lost receipt'))
        return Promise.resolve('sent')
      },
    })
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.reported).toHaveLength(1) })
    expect(h.runDomain.table('pending_external').size).toBe(1)
    await h.engine.close()
    await h.ruleDomain.close()
    await h.runDomain.close()

    const restarted = await bootEngine({ media, inbox: h.inbox.service })
    restarted.engine.registerExecutor('http', okExecutor(restarted))
    await restarted.engine.recover()
    expect(h.executors.calls).toEqual([http])
    expect(restarted.executors.calls).toEqual([])
    expect(restarted.engine.runs()[0]?.receipts[0]).toMatchObject({
      status: 'failed', detail: 'an earlier attempt may have completed; the remote outcome is uncertain and was not repeated',
    })
  })

  it('treats an expired request as denied and ignores unrelated, posted, and already settled items', async () => {
    const h = await bootEngine()
    h.engine.arm()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.inbox.settle('inbox-1', 'expired')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('denied') })
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toBe('the approval request lapsed')
    for (const listener of h.inbox.listeners) {
      listener({ type: 'posted', item: h.inbox.items.get('inbox-1')! })
      listener({ type: 'decided', item: { ...h.inbox.items.get('inbox-1')!, id: 'unrelated' as never } })
      listener({ type: 'decided', item: h.inbox.items.get('inbox-1')! })
    }
    await h.engine.close()
    expect(h.reported).toEqual([])
  })

  it('does not run an approved action when the rule was disabled, removed, or reassigned meanwhile', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h))
    const rule = await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    await h.engine.update(rule.id, { enabled: false }, { principal: ada })
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('denied') })
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toBe('the rule was disabled, removed, reassigned, or edited after the request')
    await h.engine.update(rule.id, { enabled: true }, { principal: ada })
    await h.engine.ingest(event())
    await h.engine.remove(rule.id, { principal: ada })
    h.inbox.settle('inbox-2', 'approved')
    await vi.waitFor(() => { expect(h.runDomain.table('pending_external').size).toBe(0) })
    expect(h.executors.calls).toHaveLength(0)
    await h.engine.close()
  })

  it('discards a pending row whose run was pruned', async () => {
    const h = await bootEngine()
    h.engine.arm()
    await createRule(h, { actions: [http] })
    const run = firstRun(await h.engine.ingest(event()))
    await h.runDomain.table('runs').delete(run.id)
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.runDomain.table('pending_external').size).toBe(0) })
    await h.engine.close()
  })

  it('reports a failure while settling and does not run an approved action after close', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    vi.spyOn(h.runDomain, 'transaction').mockRejectedValueOnce(new Error('disk full'))
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.reported).toHaveLength(1) })
    expect((h.reported[0] as Error).message).toBe('disk full')
    await h.engine.close()
  })

  it('records who may decide before the request can be seen, while later actions still run', async () => {
    const h = await bootEngine()
    h.engine.arm()
    const rule = await createRule(h, { actions: [http, setStatus] })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(h.space, 'execute').mockImplementation(async () => {
      entered.resolve(undefined)
      await release.promise
      return {}
    })
    const running = h.engine.ingest(event())
    await entered.promise
    expect(h.engine.approvalAuthority('inbox-1')).toEqual({ authorizer: ada, scopePage: rule.scopePage })
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'running', receipts: [{ status: 'pending-approval', inboxItem: 'inbox-1' }] })
    // A decision made while the run is still dispatching settles after the run stores its receipts.
    h.inbox.settle('inbox-1', 'rejected')
    release.resolve(undefined)
    await running
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts.map(receipt => receipt.status)).toEqual(['denied', 'done']) })
    await h.engine.close()
  })

  it('keeps a request that a crash interrupted decidable, and closes one whose item was never posted', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'posted' }))
    await h.engine.ingest(event({ id: 'unposted' }))
    for (const run of h.engine.runs()) {
      const { finishedAt: _finishedAt, ...open } = run
      await h.runDomain.table('runs').put(run.id, { ...open, outcome: 'running' })
    }
    h.inbox.items.delete('inbox-2')
    await h.engine.recover()
    const byEvent = (id: string) => h.engine.runs().find(run => run.eventId === id)
    expect(byEvent('posted')).toMatchObject({ outcome: 'pending-approval', receipts: [{ status: 'pending-approval' }] })
    expect(byEvent('unposted')).toMatchObject({ outcome: 'failed', receipts: [{ status: 'failed' }] })
    expect([...h.runDomain.table('pending_external').entries()].map(([id]) => id)).toEqual(['inbox-1'])
    await h.engine.close()
  })

  it('adds the rule page Space owners to its pending approvals only', async () => {
    const h = await bootEngine()
    vi.spyOn(h.space, 'owners').mockReturnValue(['olive'])
    const routers: Parameters<typeof h.inbox.service.registerRecipientRouter>[0][] = []
    vi.spyOn(h.inbox.service, 'registerRecipientRouter').mockImplementation((router) => {
      routers.push(router)
      return () => { routers.splice(routers.indexOf(router), 1) }
    })
    h.engine.arm()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    const item = h.inbox.items.get('inbox-1')!
    expect(routers[0]?.(item)).toEqual(['olive'])
    expect(routers[0]?.({ ...item, id: 'unrelated' as never })).toEqual([])
    await h.engine.close()
    expect(routers).toEqual([])
  })

  it('records an approval failure when the inbox refuses the request', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    h.inbox.failPost = new Error('urgent phrase')
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'failed', detail: 'urgent phrase' })
  })

  it('removes the stored request of a run that no longer exists, whether its item was posted or not', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'posted' }))
    await h.engine.ingest(event({ id: 'unposted' }))
    for (const run of h.engine.runs()) await h.runDomain.table('runs').delete(run.id)
    h.inbox.items.delete('inbox-2')
    expect(h.runDomain.table('pending_external').size).toBe(2)
    await h.engine.recover()
    expect(h.runDomain.table('pending_external').size).toBe(1)
    h.inbox.settle('inbox-1', 'approved')
    await h.engine.recover()
    expect(h.runDomain.table('pending_external').size).toBe(0)
    await h.engine.close()
  })

  it('leaves a decided request for the run that is still dispatching to settle', async () => {
    const h = await bootEngine()
    h.engine.arm()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    const run = h.engine.runs()[0]!
    await h.runDomain.table('runs').put(run.id, { ...run, outcome: 'running' })
    h.inbox.settle('inbox-1', 'approved')
    await h.engine.close()
    expect(h.runDomain.table('pending_external').size).toBe(1)
    expect(h.engine.runs()[0]?.outcome).toBe('running')
    await h.engine.close()
  })

  it('names no approval authority for an unknown request, a deleted rule, or a rule whose authorizer changed', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    expect(h.engine.approvalAuthority('inbox-9')).toBeUndefined()
    expect(h.engine.approvalAuthority('inbox-1')).toEqual({ authorizer: ada, scopePage: rule.scopePage })
    const stored = h.ruleDomain.table('rules').get(rule.id)!
    await h.ruleDomain.table('rules').put(rule.id, { ...stored, authorizer: 'someone-else' })
    expect(h.engine.approvalAuthority('inbox-1')).toBeUndefined()
    await h.ruleDomain.table('rules').delete(rule.id)
    expect(h.engine.approvalAuthority('inbox-1')).toBeUndefined()
    await h.engine.close()
  })

  it('removes the stored request when the inbox fails after admitting it', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    const post = h.inbox.service.post.bind(h.inbox.service)
    vi.spyOn(h.inbox.service, 'post').mockImplementation(async (input, admit) => {
      await post(input, admit)
      throw new Error('item not stored')
    })
    const run = firstRun(await h.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'failed', detail: 'item not stored' })
    expect(h.runDomain.table('pending_external').size).toBe(0)
    await h.engine.close()
  })

  it('rejects a second executor for a kind and lets the first be replaced after disposal', async () => {
    const h = await bootEngine()
    const first = okExecutor(h)
    const stop = h.engine.registerExecutor('http', first)
    expect(() => h.engine.registerExecutor('http', okExecutor(h))).toThrow(AutomationInvalid)
    stop()
    stop()
    const second = h.engine.registerExecutor('http', okExecutor(h))
    const third = h.engine.registerExecutor('mcp-call', first)
    stop()
    third()
    second()
  })

  it('does not start the external call when the service closed during an earlier action and skips the rest', async () => {
    const h = await bootEngine()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    h.space.execute = async () => {
      entered.resolve(undefined)
      await release.promise
      return {}
    }
    h.engine.registerExecutor('http', okExecutor(h))
    await createRule(h, { actions: [setStatus, http] }, true)
    const running = h.engine.ingest(event())
    await entered.promise
    let drained = false
    const closing = h.engine.close().then(() => { drained = true })
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(drained).toBe(false)
    } finally {
      release.resolve(undefined)
    }
    const run = firstRun(await running)
    await closing
    expect(run.receipts.map(receipt => receipt.status)).toEqual(['done', 'skipped'])
    expect(run.receipts[1]?.detail).toBe('the service closed')
    expect(h.executors.calls).toHaveLength(0)
  })

  it('aborts an external call in progress when the service closes', async () => {
    const h = await bootEngine()
    const started = Promise.withResolvers<undefined>()
    h.engine.registerExecutor('http', {
      run: (_action, context) => new Promise<string>((_resolve, reject) => {
        started.resolve(undefined)
        context.signal.addEventListener('abort', () => { reject(new Error('aborted by close')) })
      }),
    })
    await createRule(h, { actions: [http] }, true)
    const running = h.engine.ingest(event())
    await started.promise
    await h.engine.close()
    expect(firstRun(await running).receipts[0]).toMatchObject({ status: 'failed', detail: 'aborted by close' })
  })
})

describe('dry run', () => {
  it('reports what a rule would do for a sample without writing anything', async () => {
    const h = await bootEngine()
    const rule = await createRule(h, {
      conditions: { kind: 'label', mode: 'any', labels: ['hot'] }, actions: [setStatus, http],
    })
    h.space.records.set('r1', record('r1', { labels: ['hot'] }))
    expect(h.engine.test(rule.id, event())).toEqual({ matched: true, conditionsPassed: true, wouldRun: ['set-property', 'http'], needsApproval: true })
    expect(h.engine.test(rule.id, event({ kind: 'comment.created' }))).toEqual({
      matched: false, conditionsPassed: false, wouldRun: [], needsApproval: false,
    })
    h.space.records.set('r1', record('r1'))
    expect(h.engine.test(rule.id, event()).conditionsPassed).toBe(false)
    expect(h.engine.test(rule.id, event({ pageId: undefined })).matched).toBe(true)
    const approved = await createRule(h, { name: 'ok', actions: [http] }, true)
    expect(h.engine.test(approved.id, event()).needsApproval).toBe(false)
    const plain = await createRule(h, { name: 'plain', actions: [setStatus] })
    expect(h.engine.test(plain.id, event()).needsApproval).toBe(false)
    h.space.legacy.push({ triggerId: 't', databasePageId: SCOPE, propertyId: 'p', agentId: 'ag', authorizedBy: ada, kind: 'space-property-automation' })
    expect(h.engine.test(AutomationId('legacy:t'), event({ kind: 'record.property.changed', data: { propertyId: 'p' } }))).toMatchObject({
      matched: true, wouldRun: [],
    })
    expect(() => h.engine.test(AutomationId('none'), event())).toThrow(AutomationNotFound)
    expect(h.space.executed).toHaveLength(0)
    expect(h.engine.runs()).toHaveLength(0)
  })

  it('never dispatches an adapted Space trigger, because Space still runs it', async () => {
    const h = await bootEngine()
    h.space.legacy.push({ triggerId: 't', databasePageId: SCOPE, propertyId: 'p', agentId: 'ag', authorizedBy: ada, kind: 'space-property-automation' })
    const runs = await h.engine.ingest(event({ kind: 'record.property.changed', data: { propertyId: 'p' } }))
    expect(runs).toHaveLength(0)
  })
})

describe('timers and restart', () => {
  it('fires a schedule rule once per slot, including across a restart on the same storage', async () => {
    const media = new MemoryStorageMedia()
    const h = await bootEngine({ media })
    h.engine.arm()
    await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 10 }, actions: [{ kind: 'create-record', title: 'Report', recordKind: 'content' }] })
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.space.executed).toHaveLength(1) })
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.clock.now().getTime()).toBe(START.getTime() + 120_000) })
    expect(h.space.executed).toHaveLength(1)
    await h.clock.advance(9 * MINUTE)
    await vi.waitFor(() => { expect(h.space.executed.length).toBeGreaterThanOrEqual(2) })
    await h.engine.close()
    expect(h.reported).toEqual([])
  })

  it('fires a due rule once per record and lead, skipping records without a due time', async () => {
    const h = await bootEngine({ dueScanMinutes: 1 })
    h.engine.arm()
    await createRule(h, { trigger: { kind: 'record.due', leadMinutes: 30 }, actions: [{ kind: 'notify', to: ['bob'], text: 'due' }] })
    h.space.dueList = [
      record('r1', { dueAt: START.getTime() + 20 * MINUTE }),
      { ...record('r2'), dueAt: null },
      record('r3', { dueAt: START.getTime() + 25 * MINUTE }),
    ]
    h.space.records.set('r3', record('r3'))
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.inbox.items.size).toBe(2) })
    await h.clock.advance(2 * 60_000)
    await vi.waitFor(() => { expect(h.clock.now().getTime()).toBe(START.getTime() + 180_000) })
    expect(h.inbox.items.size).toBe(2)
    await h.engine.close()
  })

  it('limits the due records examined per scan and waits the scan interval', async () => {
    const h = await bootEngine({ dueScanMinutes: 5, maxDueRecordsPerScan: 1 })
    h.engine.arm()
    await createRule(h, { trigger: { kind: 'record.due', leadMinutes: 60 }, actions: [{ kind: 'notify', to: ['bob'], text: 'due' }] })
    h.space.dueList = [record('r1', { dueAt: START.getTime() + MINUTE }), record('r2', { dueAt: START.getTime() + MINUTE })]
    const scan = vi.spyOn(h.space, 'dueRecords')
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.inbox.items.size).toBe(1) })
    await h.clock.advance(60_000)
    await h.clock.advance(60_000)
    expect(scan).toHaveBeenCalledTimes(1)
    await h.clock.advance(3 * MINUTE)
    await vi.waitFor(() => { expect(scan).toHaveBeenCalledTimes(2) })
    expect(h.inbox.items.size).toBe(1)
    await h.engine.close()
  })

  it('reports an ingest failure inside a tick and keeps ticking', async () => {
    const h = await bootEngine()
    h.engine.arm()
    await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 1 } })
    h.space.canAct = () => { throw new Error('space unavailable') }
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.reported.length).toBeGreaterThan(0) })
    expect((h.reported[0] as Error).message).toBe('space unavailable')
    await h.engine.close()
  })

  it('ignores a second approval delivery after the pending row was removed', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'asked' }))
    h.inbox.settle('inbox-1', 'approved')
    await h.engine.recover()
    expect(h.executors.calls).toHaveLength(1)
    await h.engine.close()
  })

  it('drops an approval whose run is gone and refuses one that arrives after close', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'asked' }))
    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    await h.runDomain.table('runs').delete(run.id)
    h.inbox.settle('inbox-1', 'approved')
    await h.engine.recover()
    expect([...h.runDomain.table('pending_external').entries()]).toEqual([])
    await h.engine.remove(AutomationId('id-0'), { principal: ada })

    await createRule(h, { name: 'still open', actions: [http] })
    await h.engine.ingest(event({ id: 'late' }))
    await h.engine.close()
    h.inbox.settle('inbox-2', 'approved')
    await h.engine.recover()
    expect(h.executors.calls).toHaveLength(0)
    expect(h.engine.runs().find(item => item.eventId === 'late')?.receipts[0]).toMatchObject({
      status: 'failed', detail: 'the service closed before the action ran',
    })
  })

  it('does nothing in a tick after close and stops its timer', async () => {
    const h = await bootEngine()
    h.engine.arm()
    expect(h.clock.pendingTimers).toBe(1)
    await h.engine.close()
    await h.engine.close()
    expect(h.clock.pendingTimers).toBe(0)
  })

  it('marks interrupted runs failed and settles approvals decided while the Host was down', async () => {
    const media = new MemoryStorageMedia()
    const first = await bootEngine({ media })
    await createRule(first, { actions: [http] })
    await first.engine.ingest(event({ id: 'asked' }))
    await first.runDomain.table('runs').put(AutomationRunId('id-0:crashed'), {
      id: AutomationRunId('id-0:crashed'), ruleId: AutomationId('id-0'), ruleRevision: 1, eventId: 'crashed', eventKind: 'record.created',
      startedAt: START.getTime(), outcome: 'running', receipts: [],
    })
    const pending = first.inbox.items.get('inbox-1')
    if (pending === undefined) throw new Error('missing inbox-1')
    first.inbox.items.set('inbox-1', {
      ...pending,
      state: 'approved',
      decision: { verdict: 'approved', scope: 'once', by: { kind: 'human', principal: ada }, at: START.getTime() },
    })
    first.engine.registerExecutor('http', okExecutor(first))
    await first.engine.recover()
    const crashed = first.runDomain.table('runs').get(AutomationRunId('id-0:crashed'))
    expect(crashed?.outcome).toBe('failed')
    expect(crashed?.reason).toContain('interrupted')
    expect(crashed?.finishedAt).toBe(START.getTime())
    expect(first.runDomain.table('runs').get(AutomationRunId('id-0:asked'))).toMatchObject({ outcome: 'succeeded' })
    expect(first.executors.calls).toHaveLength(1)
  })

  it('waits after a restart until the policy and the target of an approved action are there', async () => {
    let ready = false
    let connected = false
    const h = await bootEngine({ autonomy: { ready: () => ready, decide: () => ({ outcome: ready ? 'allow' : 'approval' }) } })
    h.engine.registerExecutor('http', { ...okExecutor(h), connected: () => connected })
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.inbox.settle('inbox-1', 'approved')
    await h.engine.recover()
    h.engine.arm()
    ready = true
    await h.clock.advance(60_000)
    expect(h.executors.calls).toEqual([])
    expect(h.engine.runs()[0]?.outcome).toBe('pending-approval')
    connected = true
    await h.clock.advance(60_000)
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('succeeded') })
    expect(h.executors.calls).toHaveLength(1)
    await h.engine.close()
  })

  it('starts although one stored approval cannot be settled, and settles the others', async () => {
    const failure = new Error('policy broke')
    let calls = 0
    const h = await bootEngine({
      autonomy: {
        decide: ({ freshApproval }) => {
          if (!freshApproval) return { outcome: 'approval' }
          calls += 1
          if (calls === 1) throw failure
          return { outcome: 'allow' }
        },
      },
    })
    h.engine.registerExecutor('http', okExecutor(h))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'first' }))
    await h.engine.ingest(event({ id: 'second' }))
    h.inbox.settle('inbox-1', 'approved')
    h.inbox.settle('inbox-2', 'approved')
    await h.engine.recover()
    expect(h.reported).toEqual([failure])
    expect(h.executors.calls).toHaveLength(1)
  })

  it('processes an approval made after its row was scanned during startup recovery', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'first' }))
    await h.engine.ingest(event({ id: 'second' }))
    h.inbox.settle('inbox-2', 'approved')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    h.engine.registerExecutor('http', {
      run: async (action) => {
        h.executors.calls.push(action)
        entered.resolve(undefined)
        await release.promise
      },
    })
    const recovery = h.engine.recover()
    try {
      await entered.promise
      h.inbox.settle('inbox-1', 'approved')
    } finally {
      release.resolve(undefined)
      await recovery
    }
    try {
      await vi.waitFor(() => { expect(h.executors.calls).toHaveLength(2) })
    } finally {
      await h.engine.close()
    }
    expect(h.executors.calls).toEqual([http, http])
    expect(h.runDomain.table('pending_external').size).toBe(0)
  })

  it('keeps pending approvals that are still open and closes one unknown to the inbox at restart', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    await h.engine.recover()
    expect(h.runDomain.table('pending_external').size).toBe(1)
    h.inbox.items.delete('inbox-1')
    await h.engine.recover()
    expect(h.runDomain.table('pending_external').size).toBe(0)
    expect(h.engine.runs()[0]?.receipts[0]?.status).toBe('failed')
  })

  it('settles an expired approval found at restart as denied', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.inbox.items.set('inbox-1', { ...h.inbox.items.get('inbox-1')!, state: 'expired' })
    await h.engine.recover()
    expect(h.engine.runs()[0]).toMatchObject({ outcome: 'denied' })
  })
})

describe('authority, cascade, and interrupted external attempts', () => {
  it('denies notify, ask-resident, and external actions when write access is gone', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    h.space.denied.add(`${ada}:r1:write`)
    await createRule(h, { actions: [{ kind: 'notify', to: ['bob'], text: 'Heads up' }] })
    await createRule(h, { name: 'ask', actions: [ask] })
    await createRule(h, { name: 'call', actions: [http] }, true)
    const notified = firstRun(await h.engine.ingest(event({ id: 'n' })))
    const asked = firstRun(await h.engine.ingest(event({ id: 'a' })))
    const called = firstRun(await h.engine.ingest(event({ id: 'c' })))
    expect(notified.receipts[0]).toMatchObject({ status: 'denied', detail: 'the authorizer no longer has write access' })
    expect(asked.receipts[0]).toMatchObject({ status: 'denied', detail: 'the authorizer no longer has write access' })
    expect(called.receipts[0]).toMatchObject({ status: 'denied', detail: 'the authorizer no longer has write access' })
    expect(h.inbox.items.size).toBe(0)
    expect(h.duties.events).toHaveLength(0)
    expect(h.executors.calls).toHaveLength(0)
  })

  it('does not run an approved external action after the authorizer loses write access', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.space.denied.add(`${ada}:*`)
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts[0]?.status).toBe('denied') })
    expect(h.executors.calls).toHaveLength(0)
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toContain('write access')
  })

  it('does not send a second time when the completion commit fails', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    const original = h.runDomain.transaction.bind(h.runDomain)
    let commits = 0
    vi.spyOn(h.runDomain, 'transaction').mockImplementation((body) => {
      commits += 1
      if (commits === 2) return Promise.reject(new Error('completion commit failed'))
      return original(body)
    })
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.reported.map(error => (error as Error).message)).toContain('completion commit failed') })
    expect(h.executors.calls).toHaveLength(1)
    await h.engine.recover()
    expect(h.executors.calls).toHaveLength(1)
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toContain('remote outcome is uncertain')
  })

  it('retries an idempotent executor with the same key after a failed completion commit', async () => {
    const h = await bootEngine()
    h.engine.arm()
    const keys: string[] = []
    h.engine.registerExecutor('http', {
      idempotent: true,
      run: (_action, context) => {
        keys.push(context.idempotencyKey ?? '')
        h.executors.calls.push(_action)
        return Promise.resolve('sent')
      },
    })
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    const original = h.runDomain.transaction.bind(h.runDomain)
    let commits = 0
    vi.spyOn(h.runDomain, 'transaction').mockImplementation((body) => {
      commits += 1
      if (commits === 2) return Promise.reject(new Error('completion commit failed'))
      return original(body)
    })
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.executors.calls).toHaveLength(1) })
    await h.engine.recover()
    await vi.waitFor(() => { expect(h.executors.calls).toHaveLength(2) })
    expect(keys[0]).toBe(keys[1])
    expect(keys[0]?.length).toBeGreaterThan(0)
  })

  it('does not repeat a claimed attempt when its executor is gone', async () => {
    const h = await bootEngine()
    h.engine.arm()
    const stop = h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    const original = h.runDomain.transaction.bind(h.runDomain)
    let commits = 0
    vi.spyOn(h.runDomain, 'transaction').mockImplementation((body) => {
      commits += 1
      if (commits === 2) return Promise.reject(new Error('completion commit failed'))
      return original(body)
    })
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.executors.calls).toHaveLength(1) })
    stop()
    await h.engine.recover()
    expect(h.executors.calls).toHaveLength(1)
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toContain('was not repeated')
  })

  it('drops an ask-resident action whose budget cap allows no spend and still carries a zero autonomy cap', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [{ ...ask, budgetCap: 0 }] })
    const dropped = firstRun(await h.engine.ingest(event({ id: 'budget' })))
    expect(dropped.receipts[0]).toMatchObject({ status: 'dropped', detail: 'the budget cap allows no spend' })
    expect(h.duties.events).toHaveLength(0)
    const observe = await createRule(h, { name: 'observe', actions: [{ ...ask, budgetCap: 1, permission: 'ask' }] })
    const delivered = (await h.engine.ingest(event({ id: 'cap' }))).find(run => run.ruleId === observe.id)
    expect(delivered?.receipts[0]).toMatchObject({ status: 'delivered' })
    expect(h.duties.events[0]?.limits).toEqual({ autonomyCap: 4, budgetCap: 1, permission: 'ask' })

    // The token limit earlier releases wrote into new steps is raised to the default.
    h.duties.events.length = 0
    await createRule(h, { name: 'stored', actions: [{ ...ask, budgetCap: 65_536, permission: 'full' }] })
    await h.engine.ingest(event({ id: 'stored' }))
    expect(h.duties.events.map(item => item.limits)).toContainEqual({ autonomyCap: 4, budgetCap: 2_000_000, permission: 'full' })
  })

  it('stores "Full access" only for a person who may give it, and checks again when the rule starts', async () => {
    const h = await bootEngine()
    const full: AutomationAction = { ...ask, budgetCap: 1000, permission: 'full' }
    const rule = await createRule(h, { actions: [full] })
    h.space.notManagers.add(rule.authorizer)
    const editor = { principal: rule.authorizer, approveExternal: false }
    await expect(createRule(h, { name: 'second', actions: [full] })).rejects.toThrow('Only the owner of this computer or a manager')
    await expect(h.engine.update(rule.id, { actions: [full] }, editor)).rejects.toThrow('Only the owner of this computer or a manager')
    await expect(h.engine.update(rule.id, { name: 'renamed' }, editor)).resolves.toMatchObject({ name: 'renamed' })

    const run = firstRun(await h.engine.ingest(event()))
    expect(h.duties.events.at(-1)?.limits).toMatchObject({ permission: 'auto' })
    expect(run.receipts[0]).toMatchObject({ status: 'delivered', fullAccessRefused: true })
    h.space.notManagers.clear()
    await h.engine.ingest(event({ id: 'again' }))
    expect(h.duties.events.at(-1)?.limits).toMatchObject({ permission: 'full' })
  })

  it('denies a standing approval when autonomy denies it, and records an approval that is still required', async () => {
    const denied = await bootEngine({
      autonomy: { decide: () => ({ outcome: 'deny' }) },
    })
    denied.engine.registerExecutor('http', okExecutor(denied, 'sent'))
    await createRule(denied, { actions: [http] }, true)
    const run = firstRun(await denied.engine.ingest(event()))
    expect(run.receipts[0]).toMatchObject({ status: 'denied', detail: 'ctx.autonomy denied the external action' })
    expect(denied.executors.calls).toHaveLength(0)

    const still = await bootEngine({
      autonomy: { decide: () => ({ outcome: 'approval' }) },
    })
    still.engine.arm()
    still.engine.registerExecutor('http', okExecutor(still, 'sent'))
    await createRule(still, { actions: [http] })
    await still.engine.ingest(event({ id: 'fresh' }))
    still.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(still.engine.runs()[0]?.receipts[0]?.status).toBe('denied') })
    expect(still.executors.calls).toHaveLength(0)
    expect(still.engine.runs()[0]?.receipts[0]?.detail).toContain('requires approval')
  })

  it('settles an approval requested without a record, reads a row without trust, and reports the autonomy detail', async () => {
    const h = await bootEngine({ autonomy: { decide: request => request.freshApproval ? { outcome: 'approval', detail: 'level lowered' } : { outcome: 'approval' } } })
    h.engine.arm()
    const rule = await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 60 }, actions: [http] })
    await h.engine.ingest({
      id: 'tick', kind: 'schedule', scopePage: SCOPE, actor: 'system', at: START.getTime(), trust: 'internal', data: { rule: rule.id },
    })
    const stored = h.runDomain.table('pending_external').get('inbox-1')
    expect(stored).toBeDefined()
    expect(stored?.pageId).toBeUndefined()
    const { trust: _trust, ...legacy } = stored!
    await h.runDomain.table('pending_external').put('inbox-1', legacy)
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts[0]?.status).toBe('denied') })
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toBe('level lowered')
    expect(h.executors.calls).toHaveLength(0)
  })

  it('denies an approved action when ctx.autonomy now denies it', async () => {
    const h = await bootEngine({ autonomy: { decide: request => request.freshApproval ? { outcome: 'deny' } : { outcome: 'approval' } } })
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'later' }))
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.receipts[0]?.status).toBe('denied') })
    expect(h.engine.runs()[0]?.receipts[0]?.detail).toBe('ctx.autonomy denied the external action')
    expect(h.executors.calls).toHaveLength(0)
  })

  it('does not start an external call when the service closes while ctx.autonomy decides', async () => {
    const gate = Promise.withResolvers<{ outcome: 'allow' }>()
    const h = await bootEngine({ autonomy: { decide: () => gate.promise } })
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] }, true)
    const running = h.engine.ingest(event())
    await vi.waitFor(() => { expect(h.engine.runs()).toHaveLength(1) })
    const closing = h.engine.close()
    gate.resolve({ outcome: 'allow' })
    await closing
    expect(firstRun(await running).receipts[0]).toMatchObject({ status: 'failed', detail: 'the service closed before the action ran' })
    expect(h.executors.calls).toHaveLength(0)
  })

  it('does not start an approved external call when the service closes while ctx.autonomy decides', async () => {
    const gate = Promise.withResolvers<{ outcome: 'allow' }>()
    const h = await bootEngine({
      autonomy: { decide: request => request.freshApproval ? gate.promise : { outcome: 'approval' } },
    })
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event({ id: 'asked' }))
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.inbox.items.get('inbox-1')?.state).toBe('approved') })
    const closing = h.engine.close()
    gate.resolve({ outcome: 'allow' })
    await closing
    expect(h.executors.calls).toHaveLength(0)
    expect(h.runDomain.table('pending_external').get('inbox-1')?.claim).toBeUndefined()
  })

  it('keeps a timed-out executor in the drain set until it settles', async () => {
    const h = await bootEngine({ externalTimeoutSeconds: 5 })
    const release = Promise.withResolvers<string>()
    h.engine.registerExecutor('http', { run: () => release.promise })
    await createRule(h, { actions: [http] }, true)
    const pending = h.engine.ingest(event())
    await vi.waitFor(() => { expect(h.clock.pendingTimers).toBeGreaterThan(0) })
    await h.clock.advance(5000)
    expect(firstRun(await pending).receipts[0]?.detail).toContain('timed out')
    let closed = false
    const closing = h.engine.close().then(() => { closed = true })
    await new Promise(resolve => setImmediate(resolve))
    expect(closed).toBe(false)
    release.resolve('late')
    await closing
    expect(closed).toBe(true)
  })

  it('bounds a create-record cascade by the source record', async () => {
    const h = await bootEngine({ maxFiresPerRecordInWindow: 2 })
    await createRule(h, { actions: [{ kind: 'create-record', title: 'Next', recordKind: 'content' }] })
    const outcomes: string[] = []
    let page = 'r1'
    for (let step = 0; step < 12; step += 1) {
      const run = firstRun(await h.engine.ingest(event({ id: `c-${String(step)}`, pageId: page })))
      outcomes.push(run.outcome)
      if (run.outcome !== 'succeeded') break
      const detail = run.receipts[0]?.detail
      if (detail === undefined) break
      h.space.records.set(detail, record(detail, { parentId: page }))
      page = detail
    }
    expect(outcomes).toEqual(['succeeded', 'succeeded', 'skipped'])
    expect(h.space.executed).toHaveLength(2)
  })

  it('keeps a create-record that names the source page on that page budget', async () => {
    const h = await bootEngine({ maxFiresPerRecordInWindow: 1 })
    h.space.execute = () => Promise.resolve({ detail: 'r1' })
    await createRule(h, { actions: [{ kind: 'create-record', title: 'Next', recordKind: 'content' }] })
    expect(firstRun(await h.engine.ingest(event({ id: 'same' }))).outcome).toBe('succeeded')
    expect(firstRun(await h.engine.ingest(event({ id: 'again' }))).outcome).toBe('skipped')
  })

  it('records a create-record that returns no page id', async () => {
    const h = await bootEngine()
    h.space.execute = () => Promise.resolve({})
    await createRule(h, { actions: [{ kind: 'create-record', title: 'Next', recordKind: 'content' }] })
    expect(firstRun(await h.engine.ingest(event())).receipts[0]).toMatchObject({ status: 'done' })
  })

  it('waits to close until an admitted ingest finishes', async () => {
    const h = await bootEngine()
    await createRule(h, { actions: [{ kind: 'set-property', propertyId: 'p-status', value: 'Done' }] })
    const gate = Promise.withResolvers<undefined>()
    const execute = h.space.execute.bind(h.space)
    let entered = false
    h.space.execute = (principal, operation) => {
      entered = true
      return gate.promise.then(() => execute(principal, operation))
    }
    const pending = h.engine.ingest(event())
    await vi.waitFor(() => { expect(entered).toBe(true) })
    let closed = false
    const closing = h.engine.close().then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    gate.resolve(undefined)
    await pending
    await closing
    expect(closed).toBe(true)
  })

  it('records an external success that arrives after abort as uncertain', async () => {
    const h = await bootEngine()
    const started = Promise.withResolvers<undefined>()
    h.engine.registerExecutor('http', {
      run: (_action, context) => new Promise((resolve) => {
        started.resolve(undefined)
        context.signal.addEventListener('abort', () => { resolve('late') })
      }),
    })
    await createRule(h, { actions: [http] }, true)
    const pending = h.engine.ingest(event())
    await started.promise
    await h.engine.close()
    const run = firstRun(await pending)
    expect(run.receipts[0]?.status).toBe('failed')
    expect(run.receipts[0]?.detail).toContain('remote outcome is uncertain')
  })
})

describe('failed runs reach the authorizer\'s Inbox', () => {
  const broken = { run: () => Promise.reject(new Error('remote refused')) }

  it('posts one alert for a run that ends with a failed action', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', broken)
    await createRule(h, { actions: [http], name: 'Notify the ledger' }, true)
    await h.engine.ingest(event())
    expect(h.inbox.alerts).toHaveLength(1)
    expect(h.inbox.alerts[0]).toMatchObject({
      source: 'automations', to: [ada], title: 'Notify the ledger', basis: { trigger: event().kind },
    })
    expect(h.inbox.alerts[0]?.body).toBe('http: remote refused')
    await h.engine.close()
  })

  it('coalesces repeated failures of one rule inside the alert window and alerts again after it', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', broken)
    await createRule(h, { actions: [http] }, true)
    await h.engine.ingest(event())
    await h.engine.ingest({ ...event(), id: 'second', pageId: undefined, scopePage: undefined })
    await h.engine.ingest({ ...event(), id: 'third' })
    expect(new Set(h.inbox.alerts.map(alert => alert.incidentId)).size).toBe(1)
    await h.clock.advance(24 * 60 * 60 * 1000)
    await h.engine.ingest({ ...event(), id: 'next-day' })
    expect(new Set(h.inbox.alerts.map(alert => alert.incidentId)).size).toBe(2)
    await h.engine.close()
  })

  it('raises a new alert for a failure after the member resolved the previous one', async () => {
    const h = await bootEngine()
    let message = 'remote refused'
    h.engine.registerExecutor('http', { run: () => Promise.reject(new Error(message)) })
    await createRule(h, { actions: [http] }, true)
    await h.engine.ingest(event())
    const open = (): string[] => [...h.inbox.items.values()].filter(item => item.state === 'open').map(item => item.body)
    const first = [...h.inbox.items.keys()][0]!
    h.inbox.settle(first, 'done')
    message = 'certificate expired'
    await h.engine.ingest({ ...event(), id: 'second', pageId: undefined, scopePage: undefined })
    expect(open()).toEqual(['http: certificate expired'])
    h.inbox.settle([...h.inbox.items.values()].find(item => item.state === 'open')!.id, 'done')
    await h.engine.ingest({ ...event(), id: 'third', pageId: undefined, scopePage: undefined })
    await h.engine.ingest({ ...event(), id: 'fourth', pageId: undefined, scopePage: undefined })
    expect(open()).toEqual(['http: certificate expired'])
    expect(h.inbox.items.size).toBe(3)
    await h.engine.close()
  })

  it('keeps one open alert per cause and rule revision, ignoring request ids and times in the cause', async () => {
    const h = await bootEngine()
    let message = 'refused 401, request 7f3a9c1e-1111-4222-8333-944455556666 at 2026-01-02T03:04:05.006Z'
    h.engine.registerExecutor('http', { run: () => Promise.reject(new Error(message)) })
    const rule = await createRule(h, { actions: [http] }, true)
    const fail = (id: string) => h.engine.ingest({ ...event(), id, pageId: undefined, scopePage: undefined })
    await fail('one')
    message = 'refused 401, request 0b1c2d3e-9999-4aaa-8bbb-ccccddddeeee at 2026-01-02T09:08:07Z'
    await fail('two')
    expect(h.inbox.items.size).toBe(1)
    message = 'refused 500, request 123456789'
    await fail('three')
    expect(h.inbox.items.size).toBe(2)
    await h.engine.update(rule.id, { name: 'Renamed rule' }, { principal: ada, approveExternal: true }, rule.revision)
    await fail('four')
    expect(h.inbox.items.size).toBe(3)
    await h.engine.close()
  })

  it('posts an alert when an approved external action fails', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', broken)
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    expect(h.inbox.alerts).toEqual([])
    h.inbox.settle('inbox-1', 'approved')
    await vi.waitFor(() => { expect(h.inbox.alerts).toHaveLength(1) })
    await h.engine.close()
  })

  it('posts nothing for a successful or denied run', async () => {
    const h = await bootEngine()
    h.engine.arm()
    h.engine.registerExecutor('http', okExecutor(h, 'sent'))
    await createRule(h, { actions: [http] })
    await h.engine.ingest(event())
    h.inbox.settle('inbox-1', 'rejected')
    await vi.waitFor(() => { expect(h.engine.runs()[0]?.outcome).toBe('denied') })
    expect(h.inbox.alerts).toEqual([])
    await h.engine.close()
  })

  it('alerts for a run a restart left failed, and reports an alert the Inbox refuses', async () => {
    const h = await bootEngine()
    await createRule(h)
    await h.engine.ingest(event())
    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    await h.runDomain.table('runs').put(run.id, { ...run, outcome: 'running', receipts: [] })
    await h.engine.recover()
    expect(h.inbox.alerts.map(alert => alert.source)).toEqual(['automations'])

    h.inbox.failAlert = new Error('inbox is full')
    await h.runDomain.table('runs').put(run.id, { ...run, outcome: 'running', receipts: [] })
    await h.engine.recover()
    expect(h.reported).toEqual([h.inbox.failAlert])
    expect(h.engine.runs()[0]?.outcome).toBe('failed')
    await h.engine.close()
  })

  it('suppresses live and startup-recovery failure alerts when notify is false while recording runs and notify actions', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', broken)
    const rule = await createRule(h, {
      actions: [{ kind: 'notify', to: [ada], text: 'explicit notice' }, http],
      name: 'Quiet rule',
      notify: false,
    }, true)
    await h.engine.ingest(event())
    expect(h.engine.runs()[0]?.outcome).toBe('partial')
    expect(h.engine.runs()[0]?.receipts.map(receipt => receipt.status)).toEqual(['done', 'failed'])
    expect(h.inbox.alerts).toEqual([])
    expect([...h.inbox.items.values()].filter(item => item.kind !== 'alert')).toHaveLength(1)

    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    await h.runDomain.table('runs').put(run.id, { ...run, outcome: 'running', receipts: [] })
    await h.engine.recover()
    expect(h.engine.runs()[0]?.outcome).toBe('failed')
    expect(h.inbox.alerts).toEqual([])

    // Updating notify from false to true restores failure alerting.
    await h.engine.update(rule.id, { notify: true }, { principal: ada, approveExternal: true }, rule.revision)
    await h.engine.ingest({ ...event(), id: 'after-reenable' })
    expect(h.inbox.alerts).toHaveLength(1)
    expect(h.inbox.alerts[0]?.title).toBe('Quiet rule')
    await h.engine.close()
  })

  it('still alerts on failure for notify: true and legacy rules with notify omitted', async () => {
    const h = await bootEngine()
    h.engine.registerExecutor('http', broken)
    await createRule(h, { actions: [http], name: 'Explicit true', notify: true }, true)
    await createRule(h, { actions: [http], name: 'Legacy omitted' }, true)
    await h.engine.ingest(event())
    expect(h.inbox.alerts.map(alert => alert.title).sort()).toEqual(['Explicit true', 'Legacy omitted'])
    await h.engine.close()
  })
})

describe('a failed run whose rule was deleted', () => {
  it('posts no alert', async () => {
    const h = await bootEngine()
    await createRule(h)
    await h.engine.ingest(event())
    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    await h.runDomain.table('runs').put(run.id, { ...run, ruleId: 'deleted-rule' as typeof run.ruleId, outcome: 'running', receipts: [] })
    await h.engine.recover()
    expect(h.inbox.alerts).toEqual([])
    await h.engine.close()
  })

  it('names a failed action that recorded no detail', async () => {
    const h = await bootEngine()
    await createRule(h)
    await h.engine.ingest(event())
    const run = h.engine.runs()[0]
    if (run === undefined) throw new Error('no run')
    await h.runDomain.table('runs').put(run.id, { ...run, outcome: 'running', receipts: [{ index: 0, kind: 'http', status: 'failed' }] })
    await h.engine.recover()
    expect(h.inbox.alerts[0]?.body).toContain('http')
    expect(h.inbox.alerts[0]?.body).not.toContain('failed')
    await h.engine.close()
  })
})

describe('the zone of a schedule created without one', () => {
  const daily = { kind: 'schedule', weekly: { days: [1], minute: 540 } } as const
  const editor = { principal: ada, approveExternal: false }

  it('stores the configured Host zone and keeps the rule in it when the timing is replaced', async () => {
    const h = await bootEngine({ scheduleTimeZone: 'Asia/Shanghai' })
    const rule = await createRule(h, { trigger: daily })
    expect(rule.trigger).toEqual({ ...daily, utcOffsetMinutes: 0, timeZone: 'Asia/Shanghai' })
    const later = { ...daily, weekly: { days: [2], minute: 600 } }
    expect((await h.engine.update(rule.id, { trigger: later }, editor)).trigger).toEqual({ ...later, utcOffsetMinutes: 0, timeZone: 'Asia/Shanghai' })
  })

  it('keeps a stated zone or offset', async () => {
    const h = await bootEngine({ scheduleTimeZone: 'Asia/Shanghai' })
    const zoned = { ...daily, utcOffsetMinutes: 0, timeZone: 'Europe/Paris' }
    const offset = { ...daily, utcOffsetMinutes: -300 }
    expect((await createRule(h, { trigger: zoned })).trigger).toEqual(zoned)
    expect((await createRule(h, { trigger: offset })).trigger).toEqual(offset)
  })

  it('reads a stated offset of zero as UTC, on create and on replacement', async () => {
    const h = await bootEngine({ scheduleTimeZone: 'Asia/Shanghai' })
    const utc = { ...daily, utcOffsetMinutes: 0 }
    const rule = await createRule(h, { trigger: utc })
    expect(rule.trigger).toEqual(utc)
    const local = await createRule(h, { trigger: daily })
    expect((await h.engine.update(local.id, { trigger: utc }, editor)).trigger).toEqual(utc)
  })

  it('leaves a rule saved without a zone alone until its timing is edited', async () => {
    const media = new MemoryStorageMedia()
    const h = await bootEngine({ media, scheduleTimeZone: 'UTC' })
    const rule = await createRule(h, { trigger: { kind: 'schedule', everyMinutes: 60 } })
    const renamed = await h.engine.update(rule.id, { name: 'Renamed' }, editor)
    expect(renamed.trigger).toEqual(rule.trigger)
    expect((await h.engine.update(rule.id, { trigger: daily }, editor)).trigger).toEqual({ ...daily, utcOffsetMinutes: 0, timeZone: 'UTC' })
  })
})

describe('reply drafts', () => {
  const trigger = { kind: 'chat.message', channel: 'orsus:reply-draft:g1' } as const
  const posted = { groupId: 'g1', groupName: 'Launch', authorId: 'bo', messageId: 'm1', text: 'Ship it?', at: 1, memberIds: ['bo', ada, 'alice'] }

  it('requires a group, one suggestion-only agent and a message from the group listener', async () => {
    const h = await bootEngine()
    await expect(createRule(h, { trigger: { ...trigger, channel: 'orsus:reply-draft:' }, actions: [ask] })).rejects.toThrow(AutomationInvalid)
    await expect(createRule(h, { trigger, actions: [ask, http] })).rejects.toThrow(AutomationInvalid)
    await expect(createRule(h, { trigger, actions: [{ ...ask, autonomyCap: 2 }] })).rejects.toThrow(AutomationInvalid)
    const rule = await createRule(h, { trigger, actions: [ask] })
    await expect(h.engine.runNow(rule.id, { principal: ada }, rule.revision)).rejects.toThrow(AutomationInvalid)
    expect(await h.engine.ingest({
      id: 'message:m1', actor: 'bo', at: 1, trust: 'internal', kind: 'chat.message',
      data: { source: 'orsus', group: 'g1', messageId: 'm1' },
    })).toEqual([])
    for (const patch of [{ groupId: 'g2' }, { messageId: '' }, { memberIds: ['bo', ada] }, { memberIds: ['bo', 'alice'] }]) {
      expect(await h.engine.ingestGroupMessage({ ...posted, ...patch })).toEqual([])
    }
    expect(h.duties.events).toEqual([])
    expect(await h.engine.ingestGroupMessage(posted)).toMatchObject([{ eventId: 'message:m1', outcome: 'succeeded' }])
    expect(await h.engine.ingestGroupMessage(posted)).toEqual([])
    expect(h.duties.events).toHaveLength(1)
    expect(h.duties.events[0]).toMatchObject({ targets: ['alice'], limits: { permission: 'ask' } })
    const part = h.duties.events[0]?.payload[0]
    expect(part?.type === 'text' && part.text).toContain('Draft only in this work session for Orsus group "g1", original message "m1"')
    expect(h.executors.calls).toEqual([])
  })

  it('continues to support intentionally unfiltered and group-name rules', async () => {
    const h = await bootEngine()
    for (const channel of [undefined, 'Launch']) await createRule(h, { trigger: { kind: 'chat.message', channel }, actions: [ask] })
    expect(await h.engine.ingestGroupMessage({ ...posted, memberIds: [ada, 'bo'] })).toHaveLength(2)
  })
})
