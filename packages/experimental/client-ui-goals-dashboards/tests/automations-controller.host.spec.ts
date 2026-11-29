/** Authorization, dry runs, and engine failure mapping for the automation editor. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AutomationNotFound, AutomationRevisionConflict } from '@moonweaveai/dsh-experimental-automations'
import type { AutomationRulePatch, AutomationRun, AutomationRuleView } from '@moonweaveai/dsh-experimental-automations/types'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session/types'
import { Config, editorSpaceId } from '../src/automations/config.ts'
import AutomationsController from '../src/automations/controller.ts'
import type { EditorDraft } from '../src/automations/types.ts'

const SPACE = 'space-1'
const ME = 'user'
const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

interface Page { id: string; title: string; spaceId: string; lifecycle: string }
interface Deny { pageId: string; action?: 'read' | 'write'; code?: unknown; name?: string; raw?: unknown }

function draft(patch: Partial<EditorDraft> = {}): EditorDraft {
  return {
    name: 'Name', scopePage: 'page-1', enabled: true, approveExternal: false, triggerKind: 'record.created',
    triggerFields: {}, combiner: 'all', conditions: [], conditionsLocked: false,
    actions: [{ kind: 'set-property', fields: { propertyId: 'status', value: 'done' } }], ...patch,
  }
}

function stored(patch: Partial<Omit<AutomationRuleView, 'id'>> & { readonly id?: string } = {}): AutomationRuleView {
  return {
    id: 'rule-1', scopePage: 'page-1', authorizer: ME, name: 'Name', enabled: false, revision: 2, createdAt: 1, updatedAt: 5,
    trigger: { kind: 'record.created' }, conditions: { kind: 'all', of: [] },
    actions: [{ kind: 'set-property', propertyId: 'status', value: 'done' }], origin: { kind: 'native' }, ...patch,
  } as AutomationRuleView
}

function fixture(options: {
  invocation?: boolean
  principal?: { kind: string }
  member?: { spaceId: string; principalId: string } | undefined
  inactive?: boolean
  kind?: string | undefined
  pages?: readonly Page[]
  rules?: readonly AutomationRuleView[]
  denies?: readonly Deny[]
  automations?: Record<string, unknown>
  vanishAfter?: number
  proposalLog?: {
    readonly agentPreset: string
    readonly events: readonly unknown[]
    readonly inheritedEventCount?: number
  }
} = {}) {
  const ctx = new Context()
  roots.push(ctx)
  ctx.root.accessor('invocation', { get: () => options.invocation === false ? undefined
    : { peer: options.principal === undefined ? {} : { principal: options.principal } } })
  const member = 'member' in options ? options.member : { spaceId: SPACE, principalId: ME }
  ctx.provide('verifiedSpaceMember', vi.fn(() => member) as never)
  const pages = [...options.pages ?? [{ id: 'page-1', title: 'Alpha', spaceId: SPACE, lifecycle: 'active' }]]
  ctx.provide('spaceRegistry', {
    listPages: () => pages,
    getPage: (id: string) => {
      const page = pages.find(item => item.id === id)
      if (options.vanishAfter === undefined) return page
      options.vanishAfter -= 1
      return options.vanishAfter < 0 ? undefined : page
    },
    listMembers: () => options.inactive === true ? [{ principalId: ME, status: 'removed' }] : [{ principalId: ME, status: 'active' }],
    getPrincipal: () => options.kind === 'none' ? undefined : { kind: options.kind ?? 'local-user' },
    assertPageAction: (pageId: string, _principal: string, action: 'read' | 'write') => {
      const hit = options.denies?.find(row => row.pageId === pageId && (row.action === undefined || row.action === action))
      if (hit === undefined) return
      if ('raw' in hit) throw hit.raw
      const error = new Error('denied')
      error.name = hit.name ?? 'SpaceStateError'
      if ('code' in hit) Object.assign(error, { code: hit.code })
      throw error
    },
  } as never)
  const rules = [...options.rules ?? []]
  const service = {
    list: vi.fn(() => rules),
    get: vi.fn((id: string) => rules.find(rule => rule.id === id)),
    create: vi.fn(async (input: { authorizer: string; scopePage: string }) => ({ ...stored(), ...input, id: 'rule-new', revision: 1, updatedAt: 9 })),
    update: vi.fn(async (
      _id: string, patch: Partial<Omit<AutomationRuleView, 'binding'>> & Pick<AutomationRulePatch, 'binding'>, _editor: { readonly approveExternal?: boolean }, _expectedRevision: number,
    ): Promise<AutomationRuleView> => {
      // Like the engine, a null binding clears the stored one.
      const { binding, ...next } = { ...stored(), ...patch, revision: 3 }
      return binding === null || binding === undefined ? next : { ...next, binding }
    }),
    remove: vi.fn(async () => undefined),
    test: vi.fn(() => ({ matched: true, conditionsPassed: true, wouldRun: ['set-property'], needsApproval: false })),
    runs: vi.fn((): readonly AutomationRun[] => []),
    revisions: vi.fn((id: string) => rules.filter(rule => rule.id === id).map(rule => ({ rule, savedBy: rule.authorizer }))),
    previewRunNow: vi.fn(() => ({ revision: 2, wouldRun: ['set-property'], needsApproval: false, disabled: false })),
    runNow: vi.fn(async (): Promise<AutomationRun> => ({
      id: 'run-1', ruleId: 'rule-1', outcome: 'succeeded', startedAt: 7, finishedAt: 9, manualBy: ME,
      receipts: [{ index: 0, kind: 'set-property', status: 'done', durationMs: 4 }],
    } as unknown as AutomationRun)),
    ingest: vi.fn(),
  }
  ctx.provide('automations', service as never)
  if (options.proposalLog !== undefined) {
    const log = options.proposalLog
    ctx.provide('sessionQuery', { observeSession: async () => ({
      events: log.events, inheritedEventCount: log.inheritedEventCount ?? 0,
      projections: { values: { agentPreset: log.agentPreset } }, [Symbol.dispose]: () => {},
    }) } as never)
  }
  const config = { spaceId: SPACE, ...Config(options.automations === undefined ? {} : { automations: options.automations }) }
  return { ctx, controller: new AutomationsController(ctx, config), service }
}

describe('rule creator transcript', () => {
  const proposal = {
    name: 'Review notice', triggerKind: 'record.status.changed', triggerFields: { to: 'review' },
    combiner: 'all', conditions: [], actions: [{ kind: 'notify', fields: { to: '#launch', text: 'Ready' } }],
    scopePage: 'untrusted', enabled: true, approveExternal: true, conditionsLocked: true,
  }
  const request = { sessionId: SessionId('creator'), seq: SessionSeq(0) }
  function log(agentPreset: string, text = ['```automation-rule', JSON.stringify(proposal), '```'].join('\n')) {
    return {
      agentPreset,
      events: [
        { type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, message: { content: [{ type: 'text', text }] } } },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ],
    }
  }

  it('checks the original preset and dismisses proposal-supplied authority and scope', async () => {
    const original = fixture({ proposalLog: log('automation-rule') })
    Object.assign(original.service, { proposalDecision: () => undefined })
    await expect(original.controller.readProposal(request, signal())).resolves.toMatchObject({
      kind: 'pending', draft: { name: proposal.name, scopePage: '', enabled: false, approveExternal: false, conditionsLocked: false },
      pages: [{ id: 'page-1', canWrite: true }],
    })
    expect(original.service.create).not.toHaveBeenCalled()
    await expect(fixture({ proposalLog: log('standard') }).controller.readProposal(request, signal()))
      .rejects.toMatchObject({ code: 'automationsPage/not-found' })
    await expect(fixture({ proposalLog: { ...log('automation-rule'), inheritedEventCount: 1 } }).controller.readProposal(request, signal()))
      .rejects.toMatchObject({ code: 'automationsPage/not-found' })
  })

  it('enables only the recorded rule at a current writable scope, with no standing approval', async () => {
    const opened = fixture({ proposalLog: log('automation-rule') })
    const decision = vi.fn()
      .mockReturnValueOnce(undefined)
      .mockReturnValue({ kind: 'enabled', ruleId: 'rule-new' })
    Object.assign(opened.service, { proposalDecision: decision })
    await expect(opened.controller.decideProposal({ ...request, kind: 'enable', scopePage: 'page-1' }, signal()))
      .resolves.toMatchObject({ kind: 'enabled', name: proposal.name })
    expect(opened.service.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      authorizer: ME, scopePage: 'page-1', enabled: true, name: proposal.name,
      trigger: { kind: 'record.status.changed', to: 'review' },
      actions: [{ kind: 'notify', to: ['#launch'], text: 'Ready' }],
    }), { principal: ME }, expect.any(String))
    await opened.controller.decideProposal({ ...request, kind: 'enable', scopePage: 'page-1' }, signal())
    expect(opened.service.create).toHaveBeenCalledTimes(1)
    const blocked = fixture({
      proposalLog: log('automation-rule'), denies: [{ pageId: 'page-1', action: 'write', code: 'page/forbidden' }],
    })
    Object.assign(blocked.service, { proposalDecision: () => undefined })
    await expect(blocked.controller.decideProposal({ ...request, kind: 'enable', scopePage: 'page-1' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'scope-write' } })
    expect(blocked.service.create).not.toHaveBeenCalled()
  })
})

const signal = () => new AbortController().signal
const named = (name: string, errorCode: string) => Object.assign(new Error(name), { name, code: errorCode })

describe('configuration', () => {
  it('uses the Goals Space unless automations.spaceId is set, and rejects a bad count', () => {
    const defaults = Config({})
    expect(defaults.automations.maxActions).toBe(10)
    expect(editorSpaceId({ spaceId: SPACE, automations: defaults.automations })).toBe(SPACE)
    expect(editorSpaceId({ spaceId: SPACE, automations: { ...defaults.automations, spaceId: 'other' } })).toBe('other')
    expect(() => Config({ automations: { spaceId: ' pad ' } })).toThrow()
    expect(() => Config({ automations: { maxRuns: 0 } })).toThrow()
  })
})

describe('membership', () => {
  it('refuses a missing invocation, a missing member, another Space, an inactive member, and a non-human', async () => {
    await expect(fixture({ invocation: false }).controller.list(signal())).rejects.toMatchObject({ code: 'automationsPage/unauthenticated' })
    await expect(fixture({ member: undefined }).controller.list(signal())).rejects.toMatchObject({ code: 'automationsPage/unauthenticated' })
    await expect(fixture({ member: { spaceId: 'other', principalId: ME } }).controller.list(signal())).rejects.toMatchObject({ details: { reason: 'space' } })
    await expect(fixture({ inactive: true }).controller.list(signal())).rejects.toMatchObject({ details: { reason: 'inactive-member' } })
    await expect(fixture({ kind: 'none' }).controller.list(signal())).rejects.toMatchObject({ details: { reason: 'principal-kind' } })
    await expect(fixture({ kind: 'agent' }).controller.list(signal())).rejects.toMatchObject({ details: { reason: 'principal-kind' } })
    const opened = fixture({ kind: 'account' })
    await expect(opened.controller.list(signal())).resolves.toMatchObject({ rules: [] })
    expect(opened.service.ingest).not.toHaveBeenCalled()
  })
})

describe('list', () => {
  it('keeps readable rules, reports a lapsed authorizer, and caps pages without dropping a listed scope', async () => {
    const pages = [
      { id: 'page-b', title: 'Same', spaceId: SPACE, lifecycle: 'active' },
      { id: 'page-a', title: 'Same', spaceId: SPACE, lifecycle: 'active' },
      { id: 'gone', title: 'Gone', spaceId: SPACE, lifecycle: 'trashed' },
      { id: 'other', title: 'Other', spaceId: 'elsewhere', lifecycle: 'active' },
    ]
    const rules = [
      stored({ id: 'old', updatedAt: 1, scopePage: 'page-b' }),
      stored({ id: 'new', updatedAt: 2, scopePage: 'page-a', externalApproval: { digest: 'd', by: ME, at: 1 } }),
      stored({ id: 'hidden', scopePage: 'gone' }),
      stored({ id: 'foreign', scopePage: 'missing' }),
    ]
    const capped = await fixture({
      pages, rules, denies: [{ pageId: 'page-b', action: 'write', code: 'page/forbidden' }],
      automations: { maxListedRules: 1, samplePageLimit: 1 },
    }).controller.list(signal())
    expect(capped.rules.map(rule => rule.id)).toEqual(['new'])
    expect(capped.truncated).toBe(true)
    expect(capped.pages.map(page => page.id)).toEqual(['page-a'])
    expect(capped.rules[0]?.externalApproved).toBe(true)
    const both = await fixture({
      pages, rules: [stored({ id: 'old', updatedAt: 4, scopePage: 'page-b' }), stored({ id: 'tie', updatedAt: 4, scopePage: 'page-a' })],
      denies: [{ pageId: 'page-b', action: 'write', code: 'forbidden' }],
    }).controller.list(signal())
    expect(both.rules.map(rule => rule.id)).toEqual(['old', 'tie'])
    expect(both.rules[0]?.authorizerActive).toBe(false)
    expect(both.pages.map(page => page.id)).toContain('page-b')
  })

  it('aborts a cancelled read and maps a closed engine', async () => {
    const early = new AbortController()
    early.abort()
    const opened = fixture()
    await expect(opened.controller.list(early.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(opened.service.list).not.toHaveBeenCalled()
    const active = new AbortController()
    opened.service.list.mockImplementation(() => { active.abort(); return [stored()] })
    await expect(opened.controller.list(active.signal)).rejects.toMatchObject({ name: 'AbortError' })
    opened.service.list.mockImplementation(() => { throw named('AutomationClosed', 'closed') })
    await expect(opened.controller.list(signal())).rejects.toMatchObject({ code: 'automationsPage/refused' })
    opened.service.list.mockImplementation(() => { throw named('AutomationWeird', 'surprise') })
    await expect(opened.controller.list(signal())).rejects.toMatchObject({ name: 'AutomationWeird' })
    opened.service.list.mockImplementation(() => { throw Object.assign(new Error('counted'), { name: 'Automation', code: 1 }) })
    await expect(opened.controller.list(signal())).rejects.toThrow('counted')
  })
})

describe('save and remove', () => {
  it('creates as the caller and never ingests', async () => {
    const opened = fixture()
    const card = await opened.controller.save({ draft: draft() }, signal())
    expect(card.id).toBe('rule-new')
    expect(opened.service.create).toHaveBeenCalledWith(expect.objectContaining({ authorizer: ME, scopePage: 'page-1' }), expect.objectContaining({ principal: ME }))
    expect(opened.service.ingest).not.toHaveBeenCalled()
    await expect(opened.controller.save({ draft: draft({ name: '' }) }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(opened.controller.save({ draft: 'nope' } as never, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(opened.controller.save(null as never, signal())).rejects.toMatchObject({ details: { reason: 'request' } })
    await expect(fixture({ pages: [] }).controller.save({ draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'scope' } })
    await expect(fixture({ denies: [{ pageId: 'page-1', action: 'write', code: 'page/not-found' }] }).controller.save({ draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'scope-write' } })
  })

  it('updates a native rule the caller still authorizes and keeps a locked tree', async () => {
    const opened = fixture({ rules: [stored()] })
    const saved = await opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft({ conditionsLocked: true }) }, signal())
    expect(saved.revision).toBe(3)
    const hidden = await fixture({ rules: [stored()], vanishAfter: 1 }).controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())
    expect(hidden.scopeTitle).toBe('page-1')
    expect(opened.service.update.mock.calls[0]?.[1]).not.toHaveProperty('conditions')
    expect(opened.service.update.mock.calls[0]?.[1]).not.toHaveProperty('scopePage')
    expect(opened.service.update.mock.calls[0]?.[3]).toBe(2)
    opened.service.update.mockRejectedValueOnce(new AutomationRevisionConflict())
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal()))
      .rejects.toMatchObject({ code: 'automationsPage/conflict', details: { reason: 'revision' } })
    await opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft({ approveExternal: true, actions: [{ kind: 'http', fields: { method: 'GET', url: 'https://example.test' } }] }) }, signal())
    expect(opened.service.update.mock.calls[2]?.[1]).toHaveProperty('conditions')
    expect(opened.service.update.mock.calls[2]?.[2]).toMatchObject({ approveExternal: true })
    await expect(opened.controller.save({ id: 'rule-1', draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'request' } })
    await expect(opened.controller.save({ id: '  ', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(opened.controller.save({ id: 'missing', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'rule' } })
    await expect(fixture({ rules: [stored({ origin: { kind: 'space-button', triggerId: 't', agentId: 'a' } })] }).controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'legacy' } })
    await expect(fixture({ rules: [stored({ authorizer: 'other' })] }).controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'authorizer' } })
    await expect(fixture({ rules: [stored()], denies: [{ pageId: 'page-1', action: 'write', code: 'page/forbidden' }] }).controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'authorizer-write' } })
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 1, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/conflict' })
    opened.service.update.mockRejectedValueOnce(named('AutomationLimitExceeded', 'limit-exceeded'))
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/refused' })
    opened.service.update.mockRejectedValueOnce(named('AutomationInvalid', 'invalid'))
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    opened.service.update.mockRejectedValueOnce(named('AutomationForbidden', 'forbidden'))
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/forbidden' })
    opened.service.update.mockRejectedValueOnce(named('AutomationNotFound', 'not-found'))
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())).rejects.toMatchObject({ code: 'automationsPage/not-found' })
    const active = new AbortController()
    opened.service.update.mockImplementationOnce(async () => { active.abort(); return stored({ revision: 4 }) })
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, active.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('refuses to report a scope change the engine would not store', async () => {
    const opened = fixture({ rules: [stored()] })
    await expect(opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft({ scopePage: 'page-2' }) }, signal()))
      .rejects.toMatchObject({ code: 'automationsPage/invalid', details: { reason: 'scope-immutable' } })
    expect(opened.service.update).not.toHaveBeenCalled()
  })

  it('disables a rule without rewriting its stored trigger', async () => {
    const opened = fixture({ rules: [stored({ trigger: { kind: 'signal' } })] })
    await opened.controller.disable({ id: 'rule-1', expectedRevision: 2 }, signal())
    expect(opened.service.update).toHaveBeenCalledWith('rule-1', { enabled: false }, { principal: ME }, 2)
  })

  it('refuses a binding no composed service offers and keeps one the rule already holds', async () => {
    const binding = { kind: 'team' as const, id: 'circle-1' }
    const opened = fixture({ rules: [stored()] })
    await expect(opened.controller.save({ draft: draft({ binding }) }, signal()))
      .rejects.toMatchObject({ details: { reason: 'binding' } })
    const bound = fixture({ rules: [stored({ binding })] })
    await bound.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft({ binding }) }, signal())
    expect(bound.service.update.mock.calls[0]?.[1]).toMatchObject({ binding })
    await bound.controller.save({ id: 'rule-1', expectedRevision: 2, draft: draft() }, signal())
    expect(bound.service.update.mock.calls[1]?.[1]).toMatchObject({ binding: null })
  })

  it('removes a matching native rule and maps an engine failure', async () => {
    const opened = fixture({ rules: [stored()] })
    await expect(opened.controller.deleteRule({ id: 'rule-1', expectedRevision: 2 }, signal())).resolves.toEqual({ removed: true })
    expect(opened.service.remove).toHaveBeenCalledWith('rule-1', { principal: ME }, 2)
    opened.service.remove.mockRejectedValueOnce(new AutomationRevisionConflict())
    await expect(opened.controller.deleteRule({ id: 'rule-1', expectedRevision: 2 }, signal())).rejects.toMatchObject({
      code: 'automationsPage/conflict', details: { reason: 'revision' },
    })
    expect(opened.service.ingest).not.toHaveBeenCalled()
    opened.service.remove.mockRejectedValueOnce(named('AutomationNoExecutor', 'no-executor'))
    await expect(opened.controller.deleteRule({ id: 'rule-1', expectedRevision: 2 }, signal())).rejects.toMatchObject({ code: 'automationsPage/refused' })
    await expect(opened.controller.deleteRule({ id: 'rule-1', expectedRevision: 1.5 }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    const active = new AbortController()
    opened.service.remove.mockImplementationOnce(async () => { active.abort() })
    await expect(opened.controller.deleteRule({ id: 'rule-1', expectedRevision: 2 }, active.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rethrows an unexpected registry failure and treats a denied read as missing', async () => {
    await expect(fixture({ denies: [{ pageId: 'page-1', raw: new Error('offline') }] }).controller.save({ draft: draft() }, signal())).rejects.toThrow('offline')
    await expect(fixture({ denies: [{ pageId: 'page-1', action: 'write', name: 'SpaceStateError', code: 'page/revision-conflict' }] }).controller.save({ draft: draft() }, signal())).rejects.toMatchObject({ code: 'page/revision-conflict' })
    await expect(fixture({ denies: [{ pageId: 'page-1', action: 'write', raw: 'no' }] }).controller.save({ draft: draft() }, signal())).rejects.toBe('no')
    await expect(fixture({ denies: [{ pageId: 'page-1', action: 'write', name: 'SpaceStateError' }] }).controller.save({ draft: draft() }, signal())).rejects.toMatchObject({ name: 'SpaceStateError' })
    await expect(fixture({ denies: [{ pageId: 'page-1', action: 'read', code: 'page/forbidden' }] }).controller.save({ draft: draft() }, signal())).rejects.toMatchObject({ details: { reason: 'scope' } })
  })
})

describe('test and history', () => {
  it('dry-runs only for the authorizer and only calls test', async () => {
    const opened = fixture({ rules: [stored({ trigger: { kind: 'schedule', everyMinutes: 10 } })] })
    await expect(opened.controller.test({ id: 'rule-1', samplePageId: 'page-1' }, signal())).resolves.toMatchObject({ matched: true })
    expect(opened.service.test).toHaveBeenCalledWith('rule-1', expect.objectContaining({ trust: 'verified', data: { rule: 'rule-1' } }))
    expect(opened.service.ingest).not.toHaveBeenCalled()
    await expect(opened.controller.test({ id: '', samplePageId: 'page-1' }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(fixture({ rules: [stored({ authorizer: 'other' })] }).controller.test({ id: 'rule-1', samplePageId: 'page-1' }, signal())).rejects.toMatchObject({ details: { reason: 'authorizer' } })
    await expect(fixture({ rules: [stored()], denies: [{ pageId: 'page-1', action: 'write', code: 'forbidden' }] }).controller.test({ id: 'rule-1', samplePageId: 'page-1' }, signal())).rejects.toMatchObject({ details: { reason: 'authorizer-write' } })
    const pages = [
      { id: 'page-1', title: 'Alpha', spaceId: SPACE, lifecycle: 'active' },
      { id: 'sample', title: 'Sample', spaceId: 'elsewhere', lifecycle: 'active' },
    ]
    await expect(fixture({ rules: [stored()], pages }).controller.test({ id: 'rule-1', samplePageId: 'sample' }, signal())).rejects.toMatchObject({ details: { reason: 'sample' } })
    const local = [
      { id: 'page-1', title: 'Alpha', spaceId: SPACE, lifecycle: 'active' },
      { id: 'sample', title: 'Sample', spaceId: SPACE, lifecycle: 'active' },
    ]
    await expect(fixture({ rules: [stored()], pages: local, denies: [{ pageId: 'sample', action: 'read', code: 'page/forbidden' }] }).controller.test({ id: 'rule-1', samplePageId: 'sample' }, signal())).rejects.toMatchObject({ details: { reason: 'sample-read' } })
    await expect(fixture({ rules: [stored()], denies: [{ pageId: 'page-1', action: 'read', code: 'page/not-found' }] }).controller.test({ id: 'rule-1', samplePageId: 'page-1' }, signal())).rejects.toMatchObject({ details: { reason: 'rule' } })
  })

  it('shows history to a reader and omits inbox ids', async () => {
    const runs = vi.fn((): readonly AutomationRun[] => [{
      id: 'run-1' as AutomationRun['id'], ruleId: 'rule-1' as AutomationRun['ruleId'], ruleRevision: 2,
      eventId: 'event', eventKind: 'record.created', outcome: 'succeeded', startedAt: 4, finishedAt: 6, reason: 'because',
      receipts: [{ index: 0, kind: 'notify', status: 'done', detail: 'sent', inboxItem: 'inbox-1' }],
    }, {
      id: 'run-2' as AutomationRun['id'], ruleId: 'rule-1' as AutomationRun['ruleId'], ruleRevision: 2,
      eventId: 'event-2', eventKind: 'record.created', outcome: 'running', startedAt: 3,
      receipts: [{ index: 0, kind: 'notify', status: 'skipped' }],
    }])
    const opened = fixture({ rules: [stored({ authorizer: 'other' })], denies: [{ pageId: 'page-1', action: 'write', code: 'page/forbidden' }] })
    opened.service.runs.mockImplementation(runs)
    const history = await opened.controller.history({ id: 'rule-1' }, signal())
    expect(history.authorizerActive).toBe(false)
    expect(history.runs[0]).toMatchObject({ finishedAt: 6, reason: 'because' })
    expect(history.runs[0]?.receipts[0]).not.toHaveProperty('inboxItem')
    expect(history.runs[1]?.finishedAt).toBeUndefined()
    expect(runs).toHaveBeenCalledWith({ ruleId: 'rule-1', limit: 50 })
    await expect(opened.controller.history({ id: 'x'.repeat(501) }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    const visible = await fixture({ rules: [stored()] }).controller.history({ id: 'rule-1' }, signal())
    expect(visible.authorizerActive).toBe(true)
  })

  it('omits runs on descendant records the caller cannot read', async () => {
    const run = (id: string, pageId: string | undefined): AutomationRun => ({
      id: id as AutomationRun['id'], ruleId: 'rule-1' as AutomationRun['ruleId'], ruleRevision: 2,
      eventId: id, eventKind: 'record.created', outcome: 'denied', startedAt: 1, reason: `secret ${id}`,
      receipts: [{ index: 0, kind: 'notify', status: 'done', detail: `detail ${id}` }],
      ...(pageId === undefined ? {} : { pageId }),
    })
    const pages = [
      { id: 'page-1', title: 'Alpha', spaceId: SPACE, lifecycle: 'active' },
      { id: 'open', title: 'Open', spaceId: SPACE, lifecycle: 'active' },
      { id: 'secret', title: 'Secret', spaceId: SPACE, lifecycle: 'active' },
      { id: 'gone', title: 'Gone', spaceId: 'elsewhere', lifecycle: 'active' },
    ]
    const opened = fixture({ rules: [stored()], pages, denies: [{ pageId: 'secret', action: 'read', code: 'page/forbidden' }] })
    opened.service.runs.mockImplementation(() => [run('r-secret', 'secret'), run('r-open', 'open'), run('r-none', undefined), run('r-gone', 'gone')])
    const history = await opened.controller.history({ id: 'rule-1' }, signal())
    expect(history.runs.map(item => item.id)).toEqual(['r-open', 'r-none'])
    expect(JSON.stringify(history)).not.toContain('secret r-secret')
  })

  it('lists engine snapshots and restores one with an optimistic revision check', async () => {
    const earlier = stored({ revision: 1, name: 'V1', enabled: false })
    const current = stored({ revision: 2, name: 'V2' })
    const opened = fixture({ rules: [current] })
    opened.service.revisions.mockReturnValue([
      { rule: current, savedBy: current.authorizer }, { rule: earlier, savedBy: earlier.authorizer },
    ])
    const revisions = await opened.controller.listRevisions({ id: 'rule-1' }, signal())
    expect(revisions.map(item => item.revision)).toEqual([2, 1])
    expect(revisions[1]).toMatchObject({ name: 'V1', enabled: false })

    const restored = await opened.controller.restoreRevision({
      id: 'rule-1', revision: 1, expectedRevision: 2,
    }, signal())
    expect(restored).toMatchObject({ name: 'V1', revision: 3 })
    expect(opened.service.update.mock.calls[0]?.[2]).toEqual({ principal: ME, approveExternal: false })
    await expect(opened.controller.restoreRevision({
      id: 'rule-1', revision: 999, expectedRevision: 2,
    }, signal())).rejects.toMatchObject({ code: 'automationsPage/not-found' })
  })
})

describe('rule runs in the list', () => {
  const run = (id: string, startedAt: number, pageId?: string) =>
    ({ id, ruleId: 'rule-1', startedAt, outcome: 'succeeded', ...(pageId === undefined ? {} : { pageId }) }) as never as AutomationRun

  it('reports the latest readable run and offers proposal review only where Sessions can be queried', async () => {
    const pages = ['page-1', 'open', 'secret'].map(id => ({ id, title: id, spaceId: SPACE, lifecycle: 'active' }))
    const opened = fixture({ rules: [stored()], pages, proposalLog: { agentPreset: 'standard', events: [] },
      denies: [{ pageId: 'secret', action: 'read', code: 'page/forbidden' }] })
    opened.service.runs.mockReturnValue([run('hidden', 9, 'secret'), run('shown', 8, 'open'), run('plain', 7)])
    const list = await opened.controller.list(signal())
    expect(list.canReviewProposals).toBe(true)
    expect(list.rules[0]).toMatchObject({
      editable: true, latest: { startedAt: 8, outcome: 'succeeded' },
      recentRuns: [{ id: 'shown' }, { id: 'plain' }],
    })
    expect((await fixture({ rules: [stored()] }).controller.list(signal())).canReviewProposals).toBeUndefined()
  })
})

describe('logged proposal decisions', () => {
  const payload = {
    name: 'Notice', triggerKind: 'record.created', triggerFields: {}, combiner: 'all', conditions: [],
    actions: [{ kind: 'notify', fields: { to: '#a', text: 'b' } }], scopePage: '', enabled: false,
    approveExternal: false, conditionsLocked: false,
  }
  const request = { sessionId: SessionId('creator'), seq: SessionSeq(0) }
  const fenced = ['```automation-rule', JSON.stringify(payload), '```'].join('\n')
  const reply = (patch: object = {}, content: readonly object[] = [{ type: 'text', text: fenced }]) =>
    ({ type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, message: { content } }, ...patch })
  const end = (kind = 'completed', turn = 1) => ({ type: 'turn/end', data: { turn, reason: { kind } } })

  function review(options: {
    events?: readonly unknown[]
    decisions?: readonly unknown[]
    rules?: readonly AutomationRuleView[]
    denies?: readonly Deny[]
    pages?: readonly Page[]
  } = {}) {
    const opened = fixture({
      proposalLog: { agentPreset: 'automation-rule', events: options.events ?? [reply(), end()] },
      ...(options.rules === undefined ? {} : { rules: options.rules }),
      ...(options.denies === undefined ? {} : { denies: options.denies }),
      ...(options.pages === undefined ? {} : { pages: options.pages }),
    })
    const decision = vi.fn()
    for (const value of options.decisions ?? []) decision.mockReturnValueOnce(value)
    const discard = vi.fn(async () => ({ kind: 'discarded' }))
    Object.assign(opened.service, { proposalDecision: decision, discardProposal: discard })
    const enable = (scopePage = 'page-1') => opened.controller.decideProposal({ ...request, kind: 'enable', scopePage }, signal())
    return { ...opened, decision, discard, enable }
  }

  it('shows a committed decision, linking only a rule the reviewer can read', async () => {
    const discarded = review({ decisions: [{ kind: 'discarded' }] })
    await expect(discarded.controller.readProposal(request, signal())).resolves.toEqual({ kind: 'discarded', name: 'Notice' })
    const enabled = { kind: 'enabled', ruleId: 'rule-1' }
    await expect(review({ decisions: [enabled], rules: [stored()] }).controller.readProposal(request, signal()))
      .resolves.toEqual({ kind: 'enabled', name: 'Notice', ruleId: 'rule-1' })
    for (const hidden of [
      review({ decisions: [enabled] }),
      review({ decisions: [enabled], rules: [stored()], denies: [{ pageId: 'page-1', action: 'read', code: 'page/forbidden' }] }),
    ]) {
      await expect(hidden.controller.readProposal(request, signal())).resolves.toEqual({ kind: 'enabled', name: 'Notice' })
    }
  })

  it('discards once and returns the earlier decision afterwards', async () => {
    const opened = review()
    await expect(opened.controller.decideProposal({ ...request, kind: 'discard' }, signal()))
      .resolves.toEqual({ kind: 'discarded', name: 'Notice' })
    expect(opened.discard).toHaveBeenCalledOnce()
    const prior = review({ decisions: [{ kind: 'discarded' }] })
    await expect(prior.enable()).resolves.toEqual({ kind: 'discarded', name: 'Notice' })
    expect(prior.service.create).not.toHaveBeenCalled()
    await expect(prior.controller.decideProposal({ ...request, kind: 'defer' } as never, signal()))
      .rejects.toMatchObject({ details: { reason: 'proposal-decision' } })
    await expect(prior.controller.decideProposal(null as never, signal()))
      .rejects.toMatchObject({ details: { reason: 'proposal-decision' } })
  })

  it.each([
    ['a revision conflict', new AutomationRevisionConflict()],
    ['a removed rule', new AutomationNotFound('rule-1' as never)],
  ])('reports the competing decision after %s', async (_label, failure) => {
    const opened = review({ decisions: [undefined, { kind: 'discarded' }] })
    opened.service.create.mockRejectedValueOnce(failure)
    await expect(opened.enable()).resolves.toEqual({ kind: 'discarded', name: 'Notice' })
    const lost = review()
    lost.service.create.mockRejectedValueOnce(failure)
    await expect(lost.enable()).rejects.toMatchObject({ code: 'automationsPage/conflict', details: { reason: 'proposal-decision' } })
  })

  it('passes on another Enable failure', async () => {
    const opened = review()
    opened.service.create.mockRejectedValueOnce(new Error('disk'))
    await expect(opened.enable()).rejects.toThrow('disk')
  })

  it('refuses a replayed rule stored under a scope the reviewer cannot read', async () => {
    const pages = ['page-1', 'other-scope'].map(id => ({ id, title: id, spaceId: SPACE, lifecycle: 'active' }))
    const opened = review({ pages, denies: [{ pageId: 'other-scope', action: 'read', code: 'page/forbidden' }] })
    opened.service.create.mockResolvedValueOnce({ ...stored(), scopePage: 'other-scope', id: 'rule-new' })
    await expect(opened.enable()).rejects.toMatchObject({ code: 'automationsPage/not-found', details: { reason: 'scope' } })
    const readable = review({ pages, decisions: [undefined, { kind: 'enabled', ruleId: 'rule-new' }] })
    readable.service.create.mockResolvedValueOnce({ ...stored(), scopePage: 'other-scope', id: 'rule-new' })
    await expect(readable.enable()).resolves.toMatchObject({ kind: 'enabled' })
  })

  it.each([
    ['another event type', [reply({ type: 'user/message' }), end()]],
    ['a replaced message', [reply({ surfaceOp: 'replace' }), end()]],
    ['an interrupted message', [reply({ data: { turn: 1, interrupted: true, message: { content: [] } } }), end()]],
    ['an unfinished turn', [reply(), end('failed')]],
    ['another turn ending', [reply(), end('completed', 2)]],
    ['no event', []],
  ])('does not offer %s', async (_label, events) => {
    await expect(review({ events }).controller.readProposal(request, signal())).rejects.toMatchObject({ code: 'automationsPage/not-found' })
  })

  it('reads only text blocks and rejects a reply without a rule block', async () => {
    const events = [reply({}, [{ type: 'thinking' }, { type: 'text', text: 'No rule here.' }]), end()]
    await expect(review({ events }).controller.readProposal(request, signal()))
      .rejects.toMatchObject({ details: { reason: 'proposal-payload' } })
  })

  it('rejects an unusable reference, a missing query service, and a remote principal', async () => {
    const opened = review()
    for (const bad of [{ sessionId: '', seq: 0 }, { sessionId: 'creator', seq: -1 }, { sessionId: 'creator', seq: 0.5 }, null]) {
      await expect(opened.controller.readProposal(bad as never, signal()))
        .rejects.toMatchObject({ details: { reason: 'proposal-reference' } })
    }
    await expect(fixture().controller.readProposal(request, signal()))
      .rejects.toMatchObject({ details: { reason: 'proposal-reference' } })
    const remote = fixture({ principal: { kind: 'member' } })
    await expect(remote.controller.readProposal(request, signal())).rejects.toMatchObject({ details: { reason: 'local-session' } })
  })
})

describe('request validation and bindings', () => {
  it('refuses malformed disable, revision, and restore requests and maps their engine failures', async () => {
    const opened = fixture({ rules: [stored()] })
    await expect(opened.controller.disable({ id: '', expectedRevision: 2 }, signal())).rejects.toMatchObject({ details: { reason: 'request' } })
    await expect(opened.controller.listRevisions({ id: '' }, signal())).rejects.toMatchObject({ details: { reason: 'request' } })
    for (const bad of [{ id: 'rule-1', revision: 0, expectedRevision: 2 }, { id: 'rule-1', revision: 1, expectedRevision: 2, approveExternal: 'yes' }]) {
      await expect(opened.controller.restoreRevision(bad as never, signal())).rejects.toMatchObject({ details: { reason: 'request' } })
    }
    opened.service.update.mockRejectedValueOnce(new AutomationRevisionConflict()).mockRejectedValueOnce(new Error('disk'))
    await expect(opened.controller.disable({ id: 'rule-1', expectedRevision: 2 }, signal()))
      .rejects.toMatchObject({ details: { reason: 'revision' } })
    await expect(opened.controller.disable({ id: 'rule-1', expectedRevision: 2 }, signal())).rejects.toThrow('disk')
    const hidden = await fixture({ rules: [stored()], vanishAfter: 1 }).controller.disable({ id: 'rule-1', expectedRevision: 2 }, signal())
    expect(hidden.scopeTitle).toBe('page-1')
  })

  it('has no history for a legacy rule and shows the current rule when no snapshot was kept', async () => {
    const legacy = stored({ origin: { kind: 'space-button', triggerId: 't', agentId: 'a' } })
    await expect(fixture({ rules: [legacy] }).controller.listRevisions({ id: 'rule-1' }, signal())).resolves.toEqual([])
    const opened = fixture({ rules: [stored()] })
    opened.service.revisions.mockReturnValue([])
    await expect(opened.controller.listRevisions({ id: 'rule-1' }, signal()))
      .resolves.toEqual([{ revision: 2, savedAt: 5, savedBy: ME, name: 'Name', enabled: false }])
  })

  it('accepts a newly chosen channel the member can see and refuses one that is not offered', async () => {
    const opened = fixture({ rules: [stored({ binding: { kind: 'team', id: 'general' } })] })
    opened.ctx.provide('spaceChat', { channels: () => [{ id: 'general', scope: { kind: 'space', ref: SPACE } }] } as never)
    const save = (id: string) => opened.controller.save(
      { id: 'rule-1', expectedRevision: 2, draft: draft({ binding: { kind: 'channel', id } }) }, signal())
    await save('general')
    expect(opened.service.update.mock.calls[0]?.[1]).toMatchObject({ binding: { kind: 'channel', id: 'general' } })
    await expect(save('elsewhere')).rejects.toMatchObject({ details: { reason: 'binding' } })
  })
})

describe('run now, overlap, and schedule drafts', () => {
  it('previews and runs once for the authorizer after the previewed revision is confirmed', async () => {
    const opened = fixture({ rules: [stored()] })
    await expect(opened.controller.previewRunNow({ id: 'rule-1' }, signal())).resolves.toMatchObject({ revision: 2, wouldRun: ['set-property'] })
    await expect(opened.controller.runNow({ id: 'rule-1', confirmedRevision: 2 }, signal())).resolves.toMatchObject({
      id: 'run-1', manualBy: ME, receipts: [{ durationMs: 4 }],
    })
    expect(opened.service.runNow).toHaveBeenCalledWith('rule-1', { principal: ME }, 2)
    await expect(opened.controller.previewRunNow({ id: '' }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(opened.controller.runNow({ id: 'rule-1' }, signal())).rejects.toMatchObject({ code: 'automationsPage/invalid' })
    await expect(opened.controller.runNow({ id: 'rule-1', confirmedRevision: 1 }, signal())).rejects.toMatchObject({ code: 'automationsPage/conflict' })
    await expect(fixture({ rules: [stored({ authorizer: 'other' })] }).controller.previewRunNow({ id: 'rule-1' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'authorizer' } })
    await expect(fixture({ rules: [stored({ origin: { kind: 'space-button' } } as never)] }).controller.previewRunNow({ id: 'rule-1' }, signal()))
      .rejects.toMatchObject({ details: { reason: 'legacy' } })
    await expect(fixture({ rules: [stored()], denies: [{ pageId: 'page-1', action: 'write', code: 'forbidden' }] })
      .controller.previewRunNow({ id: 'rule-1' }, signal())).rejects.toMatchObject({ details: { reason: 'authorizer-write' } })
  })

  it('maps a revision conflict from the engine and rethrows other failures', async () => {
    const opened = fixture({ rules: [stored()] })
    opened.service.runNow.mockRejectedValueOnce(new AutomationRevisionConflict())
    await expect(opened.controller.runNow({ id: 'rule-1', confirmedRevision: 2 }, signal())).rejects.toMatchObject({ code: 'automationsPage/conflict' })
    opened.service.runNow.mockRejectedValueOnce(new Error('boom'))
    await expect(opened.controller.runNow({ id: 'rule-1', confirmedRevision: 2 }, signal())).rejects.toBeInstanceOf(Error)
  })

  it('stores the overlap policy and a weekly schedule on create and update', async () => {
    const opened = fixture({ rules: [stored()] })
    const scheduled = draft({
      triggerKind: 'schedule', overlap: 'skip',
      triggerFields: { mode: 'weekly', days: '1,3', time: '09:30', utcOffsetMinutes: '60' },
    })
    await opened.controller.save({ draft: scheduled }, signal())
    expect(opened.service.create.mock.calls[0]?.[0]).toMatchObject({
      overlap: 'skip', trigger: { kind: 'schedule', weekly: { days: [1, 3], minute: 570 }, utcOffsetMinutes: 60 },
    })
    await opened.controller.save({ id: 'rule-1', expectedRevision: 2, draft: scheduled }, signal())
    expect(opened.service.update.mock.calls[0]?.[1]).toMatchObject({ overlap: 'skip' })
  })
})
