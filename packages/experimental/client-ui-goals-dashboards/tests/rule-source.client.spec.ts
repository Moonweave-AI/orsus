/** The rule provider: member-bounded reads, row projection, and observer lifecycle. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { AutomationRuleFeed } from '@moonweaveai/dsh-client-ui-schedule/client'
import { en, zh } from '../src/automations/locales.ts'
import type { AutomationsPort } from '../src/automations/port.ts'
import { createRuleSource, ruleRow } from '../src/automations/rule-source.ts'
import { card, draft, fail, list, ok, port } from './automations.support.client.ts'

const t = makeTranslate(en)
const Detail = () => null

function access(initial: AbortSignal | undefined) {
  let state = { signal: initial, revision: 0 }
  const listeners = new Set<() => void>()
  return {
    access: {
      getSnapshot: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    listeners,
    switchTo(signal: AbortSignal | undefined) {
      state = { signal, revision: state.revision + 1 }
      for (const listener of [...listeners]) listener()
    },
  }
}

function setup(
  initial: AbortSignal | null = new AbortController().signal,
  scripted: ReturnType<typeof port> & Pick<AutomationsPort, 'disable'> = port(),
) {
  const member = access(initial ?? undefined)
  const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
  const heard = vi.fn()
  return { member, source, scripted, heard, unsubscribe: () => source.subscribe(heard) }
}

async function settled(
  source: { getSnapshot: () => AutomationRuleFeed }, status: AutomationRuleFeed['status'],
): Promise<AutomationRuleFeed> {
  await vi.waitFor(() => { expect(source.getSnapshot().status).toBe(status) })
  return source.getSnapshot()
}

afterEach(() => { vi.restoreAllMocks() })

describe('ruleRow', () => {
  it('summarizes the trigger and scope and keeps a native, enabled rule active', () => {
    const row = ruleRow(card({ name: 'Tag', scopeTitle: 'Alpha' }), t)
    expect(row).toMatchObject({ id: 'rule-1', title: 'Tag', inactive: false })
    expect(row.summary()).toBe(`${t('trigger.record.created')} · Alpha → ${t('action.set-property')}`)
  })

  it('omits an unreadable scope and a kind the editor has no copy for', () => {
    expect(ruleRow(card({ scopeTitle: '' }), t).summary()).toBe(`${t('trigger.record.created')} → ${t('action.set-property')}`)
    expect(ruleRow(card({ scopeTitle: '', draft: draft({ triggerKind: 'mystery' }) }), t).summary())
      .toBe(`mystery → ${t('action.set-property')}`)
  })

  it('follows the current language on every read', () => {
    let translate = t
    const live: typeof t = (...args) => translate(...args)
    const row = ruleRow(card({ scopeTitle: '' }), live)
    expect(row.summary()).toBe(`${en['trigger.record.created']} → ${en['action.set-property']}`)
    expect(row.executionSubject?.()).toBe('Rule engine')
    translate = makeTranslate(zh)
    expect(row.summary()).toBe(`${zh['trigger.record.created']} → ${zh['action.set-property']}`)
    expect(row.executionSubject?.()).toBe('规则引擎')
  })

  it('marks a stored-enabled signal rule unsupported and offers only to disable it', async () => {
    const stored = card({ editable: true, enabled: true, draft: draft({ triggerKind: 'signal', triggerFields: { entity: 'acme' } }) })
    expect(ruleRow(stored, t)).toMatchObject({ title: 'Stored', inactive: true })
    expect(ruleRow(stored, t).unsupported?.()).toBe(en['catalog.unsupported'])
    expect(ruleRow(card({ enabled: false, draft: stored.draft }), t).unsupported).toBeUndefined()
    const scripted = port(() => Promise.resolve(ok(list({ rules: [stored] }))))
    const disable = vi.fn(async () => ok(card({ enabled: false })))
    const { source, unsubscribe } = setup(new AbortController().signal, { ...scripted, disable })
    const stop = unsubscribe()
    const feed = await settled(source, 'ready')
    if (feed.status !== 'ready') throw new Error('Expected the rule list')
    await expect(feed.rows[0]?.setEnabled?.(true)).resolves.toBe(en['triggerRetired'])
    await expect(feed.rows[0]?.setEnabled?.(false)).resolves.toBeNull()
    expect(disable).toHaveBeenCalledWith({ id: stored.id, expectedRevision: stored.revision }, expect.any(AbortSignal))
    expect(scripted.save).not.toHaveBeenCalled()
    stop()
  })

  it('names the asked agent and the bound team as the executor', () => {
    const bound = card({ draft: draft({
      actions: [{ kind: 'ask-resident', fields: { resident: 'res-1' } }], binding: { kind: 'team', id: 'circle-1' },
    }) })
    expect(ruleRow(bound, t, { executors: [{ id: 'res-1', name: 'Ada' }], teams: [{ id: 'circle-1', name: 'Core' }] })
      .executionSubject?.()).toBe('Ada · Team Core')
    expect(ruleRow(bound, t).executionSubject?.()).toBe('res-1 · Team circle-1')
  })

  it('marks disabled, legacy, and lapsed-authorizer rules inactive', () => {
    expect(ruleRow(card({ enabled: false }), t).inactive).toBe(true)
    expect(ruleRow(card({ origin: 'space-button' }), t).inactive).toBe(true)
    expect(ruleRow(card({ authorizerActive: false }), t).inactive).toBe(true)
  })
})

describe('createRuleSource', () => {
  it('toggles only a writable rule at the displayed revision without granting an approval', async () => {
    const native = card({ editable: true, draft: draft({ approveExternal: true }) })
    const scripted = port()
    scripted.list.mockResolvedValue(ok(list({ rules: [native] })))
    const { source, unsubscribe } = setup(new AbortController().signal, scripted)
    const stop = unsubscribe()
    const feed = await settled(source, 'ready')
    if (feed.status !== 'ready') throw new Error('Expected the rule list')
    scripted.save.mockResolvedValueOnce(ok(card({ enabled: false, revision: native.revision + 1 })))
    await expect(feed.rows[0]?.setEnabled?.(false)).resolves.toBeNull()
    expect(scripted.save).toHaveBeenCalledWith({
      id: native.id, expectedRevision: native.revision, draft: { ...native.draft, enabled: false, approveExternal: false },
    }, expect.any(AbortSignal))
    stop()
  })

  it('labels the type and the create entry and exposes the editor', () => {
    const { source } = setup()
    expect(source.label()).toBe(en['rules.type'])
    expect(source.newLabel()).toBe(en['rules.new'])
    expect(source.Detail).toBe(Detail)
    expect(source.getSnapshot()).toEqual({ status: 'loading' })
  })

  it('reads with the first observer, publishes rows, and stops with the last', async () => {
    const { source, scripted, heard, member } = setup(null, port(() => Promise.resolve(ok(list({ rules: [card()] })))))
    member.switchTo(new AbortController().signal)
    const first = source.subscribe(heard)
    const second = source.subscribe(vi.fn())
    expect(scripted.list).toHaveBeenCalledTimes(1)
    const feed = await settled(source, 'ready')
    expect(feed.status === 'ready' && feed.rows.map(row => row.title)).toEqual(['Stored'])
    expect(feed.status === 'ready' && feed.notice).toBeUndefined()
    expect(heard).toHaveBeenCalled()
    expect(source.getSnapshot()).toBe(feed)
    const signal = scripted.list.mock.calls[0]![0]!
    first()
    expect(member.listeners.size).toBe(1)
    second()
    expect(member.listeners.size).toBe(0)
    expect(signal.aborted).toBe(true)
  })

  it('shows the locked notice without a member and reads again when one arrives', async () => {
    const { source, scripted, member } = setup(null)
    const stop = source.subscribe(vi.fn())
    const locked = await settled(source, 'locked')
    expect(locked.status === 'locked' && locked.message()).toBe(en['error.unauthenticated'])
    expect(scripted.list).not.toHaveBeenCalled()
    member.switchTo(new AbortController().signal)
    await settled(source, 'ready')
    expect(scripted.list).toHaveBeenCalledTimes(1)
    stop()
  })

  it('treats an aborted member signal as locked and cancels the read in flight', async () => {
    const lifetime = new AbortController()
    const { source, scripted, member } = setup(lifetime.signal)
    const stop = source.subscribe(vi.fn())
    const request = scripted.list.mock.calls[0]![0]!
    expect(request.aborted).toBe(false)
    lifetime.abort()
    expect(request.aborted).toBe(true)
    member.switchTo(lifetime.signal)
    await settled(source, 'locked')
    stop()
  })

  it('drops a read that a newer read superseded', async () => {
    const scripted = port()
    const late = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    scripted.list.mockReturnValueOnce(late.promise)
    const { source } = setup(null, scripted)
    const member = access(new AbortController().signal)
    const own = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = own.subscribe(vi.fn())
    own.refresh()
    await settled(own, 'ready')
    late.resolve(ok(list({ rules: [card({ name: 'Late' })] })))
    await Promise.resolve()
    const feed = own.getSnapshot()
    expect(feed.status === 'ready' && feed.rows).toEqual([])
    stop()
    expect(source.getSnapshot().status).toBe('loading')
  })

  it('ignores a failure from a superseded read', async () => {
    const scripted = port()
    const late = Promise.withResolvers<Awaited<ReturnType<typeof scripted.list>>>()
    scripted.list.mockReturnValueOnce(late.promise)
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = source.subscribe(vi.fn())
    source.refresh()
    await settled(source, 'ready')
    late.reject(new Error('late'))
    await Promise.resolve()
    expect(source.getSnapshot().status).toBe('ready')
    stop()
  })

  it('reports a failed read with the reason and recovers on refresh', async () => {
    const scripted = port(() => Promise.resolve(fail('automationsPage/forbidden')))
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = source.subscribe(vi.fn())
    const failed = await settled(source, 'failed')
    expect(failed.status === 'failed' && failed.message()).toBe(en['error.forbidden'])
    scripted.list.mockResolvedValueOnce(ok(list({ rules: [card()] })))
    source.refresh()
    await settled(source, 'ready')
    stop()
  })

  it('reports a thrown read as the generic failure', async () => {
    const scripted = port(() => Promise.reject(new Error('network')))
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = source.subscribe(vi.fn())
    const failed = await settled(source, 'failed')
    expect(failed.status === 'failed' && failed.message()).toBe(en['error.generic'])
    stop()
  })

  it('treats an unauthenticated failure as locked', async () => {
    const denied = new RemoteError('automationsPage/unauthenticated', 'no', { reason: 'x' })
    const scripted = port(() => Promise.resolve({ ok: false as const, error: denied }))
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = source.subscribe(vi.fn())
    await settled(source, 'locked')
    stop()
  })

  it('adds the truncation notice when the Host listed only part of the rules', async () => {
    const scripted = port(() => Promise.resolve(ok(list({ rules: [card()], truncated: true }))))
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail })
    const stop = source.subscribe(vi.fn())
    const feed = await settled(source, 'ready')
    expect(feed.status === 'ready' && feed.notice?.()).toBe(en.truncated)
    stop()
  })

  it('does not read on refresh while nothing observes it', () => {
    const { source, scripted } = setup()
    source.refresh()
    expect(scripted.list).not.toHaveBeenCalled()
  })

  it('keeps the other observers after one unsubscribes twice', async () => {
    const { source, scripted } = setup()
    const first = source.subscribe(vi.fn())
    const second = source.subscribe(vi.fn())
    first()
    first()
    expect(scripted.list).toHaveBeenCalledTimes(1)
    second()
  })
})

describe('rule rows and switches', () => {
  async function rows(patch: Partial<Parameters<typeof list>[0]>, scripted = port()) {
    scripted.list.mockResolvedValue(ok(list(patch)))
    const member = access(new AbortController().signal)
    const source = createRuleSource({ port: scripted, access: member.access, t, Detail, Proposal: Detail })
    const stop = source.subscribe(vi.fn())
    const feed = await settled(source, 'ready')
    if (feed.status !== 'ready') throw new Error('Expected the rule list')
    return { feed, source, member, scripted, stop }
  }

  it('reports recent and latest runs, the review permission, the proposal card, and a bound channel', async () => {
    const bound = card({
      draft: draft({ binding: { kind: 'channel', id: 'ch-1' } }),
      latest: { id: 'run-2', startedAt: 20, outcome: 'succeeded' } as never,
      recentRuns: [{ id: 'run-2', startedAt: 20, outcome: 'succeeded' }],
    })
    const { feed, source, stop } = await rows({ rules: [bound], canReviewProposals: true, channels: [{ id: 'ch-1', name: 'Launch' }] })
    const [row] = feed.rows
    expect(row?.recentRuns).toEqual([{ id: 'run-2', at: 20, outcome: 'succeeded' }])
    expect(row?.latestRun).toEqual({ at: 20, outcome: 'succeeded' })
    expect(row?.latest?.()).toContain(new Date(20).toLocaleString())
    expect(row?.executionSubject?.()).toBe(`Rule engine · ${t('binding.channelNamed', { name: 'Launch' })}`)
    expect(feed.canReviewProposals).toBe(true)
    expect(source.Proposal).toBe(Detail)
    stop()
  })

  it('offers no switch for a rule it cannot write or compile, or a retired rule it cannot disable', async () => {
    const { feed, stop } = await rows({ rules: [
      card({ id: 'locked', editable: false }),
      card({ id: 'broken', editable: true, draft: draft({ name: '' }) }),
      card({ id: 'retired', editable: true, draft: draft({ triggerKind: 'signal' }) }),
    ] })
    expect(feed.rows.map(row => row.setEnabled)).toEqual([undefined, undefined, undefined])
    stop()
  })

  it.each<[string, () => ReturnType<AutomationsPort['save']>, string | null]>([
    ['the Host refuses', () => Promise.resolve(fail('automationsPage/forbidden')), en['error.forbidden']],
    ['the call throws', () => Promise.reject(new Error('down')), en['error.generic']],
  ])('states why a switch failed when %s', async (_label, answer, message) => {
    const { feed, scripted, stop } = await rows({ rules: [card({ editable: true })] })
    scripted.save.mockImplementationOnce(answer)
    await expect(feed.rows[0]?.setEnabled?.(false)).resolves.toBe(message)
    stop()
  })

  it.each(['resolves', 'throws'] as const)('says nothing when access ends before the write %s', async (end) => {
    const { feed, member, scripted, stop } = await rows({ rules: [card({ editable: true })] })
    const lease = new AbortController()
    member.switchTo(lease.signal)
    scripted.save.mockImplementationOnce(() => {
      lease.abort()
      return end === 'resolves' ? Promise.resolve(ok(card())) : Promise.reject(new Error('aborted'))
    })
    await expect(feed.rows[0]?.setEnabled?.(false)).resolves.toBeNull()
    stop()
  })

  it('does not reread after a write that outlives every observer', async () => {
    const { feed, scripted, stop } = await rows({ rules: [card({ editable: true })] })
    stop()
    const reads = scripted.list.mock.calls.length
    await expect(feed.rows[0]?.setEnabled?.(false)).resolves.toBeNull()
    expect(scripted.list).toHaveBeenCalledTimes(reads)
  })

  it('refuses a switch without a signed-in member', async () => {
    const retired = card({ id: 'retired', editable: true, draft: draft({ triggerKind: 'signal' }) })
    const scripted = Object.assign(port(), { disable: vi.fn(async () => ok(card())) })
    const { feed, member, stop } = await rows({ rules: [card({ editable: true }), retired] }, scripted)
    member.switchTo(undefined)
    for (const row of feed.rows) await expect(row.setEnabled?.(false)).resolves.toBe(en['error.unauthenticated'])
    expect(scripted.save).not.toHaveBeenCalled()
    expect(scripted.disable).not.toHaveBeenCalled()
    stop()
  })
})
