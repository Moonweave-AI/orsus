import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { carrierFailure } from '@moonweaveai/orsus-api-gateway/client'
import { ConnectionLostError, installConnection, type ConnectionHandle } from '@moonweaveai/orsus-client-connection/client'
import { apply, inject } from '../src/client/index.ts'
import { createLocalOwnerBinding, type LocalOwnerRemote } from '../src/client/local-owner.ts'
import type { SpaceLocalOwnerResult } from '../src/protocol.ts'

const contribution = vi.hoisted(() => ({ package: 'fixture-space-peer', descriptors: [] }))
vi.mock('@moonweaveai/orsus-experimental-space-peer-auth/remote', () => ({ default: contribution }))

const owner: SpaceLocalOwnerResult = { owner: { spaceId: 'space-1' as never, principalId: 'principal-1' as never } }
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

type Answer = { ok: true; value: SpaceLocalOwnerResult } | { ok: false; error: { code: string; message: string } }

function fakeGeneration(initial: number | undefined) {
  const listeners = new Set<() => void>()
  const state = { value: initial }
  return {
    state,
    generation: {
      getSnapshot: () => state.value,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    change(value: number | undefined) { state.value = value; for (const listener of [...listeners]) listener() },
    listeners,
  }
}

function fakeRemote(answer: () => Promise<Answer>) {
  const calls: AbortSignal[] = []
  const remote: LocalOwnerRemote = { localOwner: (signal) => { calls.push(signal); return answer() as ReturnType<LocalOwnerRemote['localOwner']> } }
  return { remote, calls }
}

describe('local owner binding Space selection', () => {
  const other: SpaceLocalOwnerResult = { owner: { spaceId: 'space-2' as never, principalId: 'principal-2' as never } }
  const boot = async (select?: (spaceId: string, signal: AbortSignal) => Promise<SpaceLocalOwnerResult | undefined>, initial = 1) => {
    const connection = fakeGeneration(initial)
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    const lifetime = new AbortController()
    const binding = createLocalOwnerBinding(connection.generation, remote, lifetime.signal, undefined, undefined, select)
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')).toBeDefined() })
    return { binding, calls, connection, lifetime }
  }

  it('switches the lease to the Space the Host selected', async () => {
    const select = vi.fn(async () => other)
    const { binding } = await boot(select)
    const notified = vi.fn()
    binding.subscribe(notified)
    await binding.selectSpace?.('space-2')
    expect(select).toHaveBeenCalledWith('space-2', expect.any(AbortSignal))
    expect(binding.getPrincipalId?.('space-2')).toBe('principal-2')
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(notified).toHaveBeenCalled()
  })

  it('does nothing when that Space is already leased, the Connection has no generation, or the binding ended', async () => {
    const select = vi.fn(async () => other)
    const { binding, connection, lifetime } = await boot(select)
    await binding.selectSpace?.('space-1')
    connection.change(undefined)
    await binding.selectSpace?.('space-2')
    lifetime.abort()
    await binding.selectSpace?.('space-2')
    expect(select).not.toHaveBeenCalled()
  })

  it('looks the owner up again when the Host cannot switch Spaces', async () => {
    const { binding, calls } = await boot(undefined)
    await binding.selectSpace?.('space-2')
    await vi.waitFor(() => { expect(calls).toHaveLength(2) })
  })

  it('looks the owner up again when the Host selects no owner or the request fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const none = await boot(async () => undefined)
    await none.binding.selectSpace?.('space-2')
    await vi.waitFor(() => { expect(none.calls).toHaveLength(2) })
    expect(error).not.toHaveBeenCalled()
    const failing = await boot(async () => { throw new Error('select refused') })
    await failing.binding.selectSpace?.('space-2')
    expect(error).toHaveBeenCalledWith('[space-peer-auth] active Space switch failed', expect.any(Error))
    await vi.waitFor(() => { expect(failing.calls).toHaveLength(2) })
  })

  it('drops a selection that finishes after the binding ended', async () => {
    const pending = Promise.withResolvers<SpaceLocalOwnerResult | undefined>()
    const { binding, lifetime } = await boot(() => pending.promise)
    const selecting = binding.selectSpace?.('space-2')
    lifetime.abort()
    pending.resolve(other)
    await selecting
    expect(binding.getPrincipalId?.('space-2')).toBeUndefined()
  })

  it('stays quiet about a failed selection that was superseded by the end of the binding', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pending = Promise.withResolvers<SpaceLocalOwnerResult | undefined>()
    const { binding, lifetime } = await boot(() => pending.promise)
    const selecting = binding.selectSpace?.('space-2')
    lifetime.abort()
    pending.reject(new Error('aborted'))
    await selecting
    expect(error).not.toHaveBeenCalled()
  })
})

describe('local owner binding', () => {
  it('keeps one identity across renewals of the same owner and ends it when the generation is replaced', async () => {
    const connection = fakeGeneration(1)
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    const watch = vi.fn((_refresh: () => void) => () => {})
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, watch)
    await vi.waitFor(() => { expect(binding.getIdentity?.('space-1')).toBeDefined() })
    const identity = binding.getIdentity?.('space-1')
    const lease = binding.getSnapshot('space-1')
    expect(binding.getIdentity?.('space-2')).toBeUndefined()

    watch.mock.calls[0]![0]()
    expect(lease?.aborted).toBe(true)
    expect(binding.getIdentity?.('space-1')).toBe(identity)
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')).toBeDefined() })
    expect(calls).toHaveLength(2)
    expect(binding.getIdentity?.('space-1')).toBe(identity)
    expect(identity?.aborted).toBe(false)

    connection.change(2)
    expect(identity?.aborted).toBe(true)
    await vi.waitFor(() => { expect(binding.getIdentity?.('space-1')).toBeDefined() })
    expect(binding.getIdentity?.('space-1')).not.toBe(identity)
  })

  it('asks the Host again on request, so a page without a member can open', async () => {
    let answer: Answer = { ok: true, value: { owner: null } }
    const { remote, calls } = fakeRemote(async () => answer)
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal)
    await vi.waitFor(() => { expect(binding.isUnbound?.()).toBe(true) })
    answer = { ok: true, value: owner }
    binding.refresh?.()
    expect(binding.isPending?.()).toBe(true)
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')).toBeDefined() })
    expect(calls).toHaveLength(2)
  })

  it('keeps only the old render identity through transport loss and withdraws it before validating a replacement', async () => {
    const connection = fakeGeneration(1)
    const next = Promise.withResolvers<Answer>()
    const answers = [Promise.resolve<Answer>({ ok: true, value: owner }), next.promise]
    const { remote } = fakeRemote(() => answers.shift()!)
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    await vi.waitFor(() => { expect(binding.getPrincipalId?.('space-1')).toBe('principal-1') })
    const presentation = binding.getPresentation?.('space-1')
    const lease = binding.getSnapshot('space-1')
    expect(presentation).toBeDefined()

    connection.change(undefined)
    expect(lease?.aborted).toBe(true)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(binding.getPrincipalId?.('space-1')).toBeUndefined()
    expect(binding.getPresentation?.('space-1')).toBe(presentation)
    expect(binding.getPresentation?.('space-2')).toBeUndefined()

    connection.change(2)
    expect(binding.getPresentation?.('space-1')).toBeUndefined()
    next.resolve({ ok: true, value: { owner: { spaceId: 'space-1' as never, principalId: 'principal-2' as never } } })
    await vi.waitFor(() => { expect(binding.getPrincipalId?.('space-1')).toBe('principal-2') })
    expect(binding.getPresentation?.('space-1')).not.toBe(presentation)
  })

  it('keeps the page of the owner while a membership change is confirmed', async () => {
    const answer = Promise.withResolvers<Answer>()
    const answers = [Promise.resolve<Answer>({ ok: true, value: owner }), answer.promise]
    const { remote } = fakeRemote(() => answers.shift()!)
    const watch = vi.fn((_refresh: () => void) => () => {})
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal, watch)
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    const presentation = binding.getPresentation?.('space-1')
    watch.mock.calls[0]![0]()
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(binding.getPresentation?.('space-1')).toBe(presentation)
    answer.resolve({ ok: true, value: owner })
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')).toBeDefined() })
    expect(binding.getPresentation?.('space-1')).toBe(presentation)
  })

  it.each([
    ['another member is the owner', async () => ({ ok: true, value: { owner: { spaceId: 'space-1', principalId: 'principal-2' } } })],
    ['nobody is bound', async () => ({ ok: true, value: { owner: null } })],
    ['the Host refuses', async () => ({ ok: false, error: { code: 'gateway/internal', message: 'no' } })],
    ['no answer arrives', async () => { throw new Error('offline') }],
  ])('withdraws the page after a membership change when %s', async (_name, second) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const answers = [async () => ({ ok: true, value: owner }), second]
    const { remote } = fakeRemote(() => answers.shift()!() as Promise<Answer>)
    const watch = vi.fn((_refresh: () => void) => () => {})
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal, watch)
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    const presentation = binding.getPresentation?.('space-1')
    const seen = vi.fn(() => binding.getPresentation?.('space-1'))
    binding.subscribe(seen)
    watch.mock.calls[0]![0]()
    await vi.waitFor(() => { expect(seen.mock.results.at(-1)?.value).not.toBe(presentation) })
    error.mockRestore()
  })

  it('withdraws the presentation when member access is invalidated during an outage', async () => {
    const connection = fakeGeneration(1)
    const { remote } = fakeRemote(async () => ({ ok: true, value: owner }))
    const watch = vi.fn((_refresh: () => void) => () => {})
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, watch)
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    connection.change(undefined)
    expect(binding.getPresentation?.('space-1')).toBeDefined()
    const [refresh] = watch.mock.calls[0]!
    refresh()
    expect(binding.getPresentation?.('space-1')).toBeUndefined()
    expect(binding.getSnapshot('space-1')).toBeUndefined()
  })

  it('withdraws the retained render when the Host refuses authorization before a replacement stream is ready', async () => {
    const connection = fakeGeneration(1)
    const answers: Answer[] = [{ ok: true, value: owner }, { ok: false, error: { code: 'gateway/internal', message: 'Host refused the request' } }]
    const { remote, calls } = fakeRemote(async () => answers.shift()!)
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    connection.change(undefined)
    state = 'disconnected'
    listener?.()
    expect(calls).toHaveLength(1)
    expect(binding.getPresentation?.('space-1')).toBeDefined()
    state = 'connecting'
    listener?.()
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeUndefined() })
    expect(binding.isUnbound?.()).toBe(true)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(calls).toHaveLength(2)
  })
  it('sends no reconnection check while a generation is still active', async () => {
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    state = 'connecting'
    listener?.()
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['confirms the same owner', owner, true],
    ['names another owner of the Space', { owner: { spaceId: 'space-1' as never, principalId: 'principal-2' as never } }, false],
  ] as const)('keeps the retained render only while a reconnection check %s', async (_case, answer, kept) => {
    const connection = fakeGeneration(1)
    const answers: Answer[] = [{ ok: true, value: owner }, { ok: true, value: answer }]
    const { remote, calls } = fakeRemote(async () => answers.shift()!)
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    connection.change(undefined)
    state = 'connecting'
    listener?.()
    expect(calls).toHaveLength(2)
    await new Promise((resolve) => { setTimeout(resolve) })
    expect(binding.getPresentation?.('space-1') !== undefined).toBe(kept)
  })

  it.each([
    ['could not reach the Host', new TypeError('Failed to fetch')],
    ['was ended with its dropped connection', new ConnectionLostError()],
  ])('keeps the retained render when a reconnection check %s', async (_case, cause) => {
    const connection = fakeGeneration(1)
    const answers: Answer[] = [{ ok: true, value: owner }, carrierFailure('spaceMemberSearch/localOwner', cause)]
    const { remote } = fakeRemote(async () => answers.shift()!)
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    const presentation = binding.getPresentation?.('space-1')
    connection.change(undefined)
    state = 'connecting'
    listener?.()
    await new Promise((resolve) => { setTimeout(resolve) })
    expect(binding.getPresentation?.('space-1')).toBe(presentation)
    expect(binding.isUnbound?.()).toBe(false)
  })

  it('keeps the retained render when a superseded reconnection check fails after the transport recovers', async () => {
    const connection = fakeGeneration(1)
    const check = Promise.withResolvers<Answer>()
    const answers = [Promise.resolve<Answer>({ ok: true, value: owner }), check.promise]
    const { remote, calls } = fakeRemote(() => answers.shift()!)
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    const presentation = binding.getPresentation?.('space-1')
    connection.change(undefined)
    state = 'connecting'
    listener?.()
    expect(calls).toHaveLength(2)
    state = 'connected'
    listener?.()
    expect(calls[1]?.aborted).toBe(true)
    check.reject(new Error('aborted check'))
    await check.promise.catch(() => {})
    await Promise.resolve()
    expect(binding.getPresentation?.('space-1')).toBe(presentation)
  })

  it('holds a lease while the Host reports an owner and refreshes it on a new Connection generation', async () => {
    const connection = fakeGeneration(1)
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    const listener = vi.fn()
    binding.subscribe(listener)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')?.aborted).toBe(false) })
    const first = binding.getSnapshot('space-1')
    expect(binding.getSnapshot('space-2')).toBeUndefined()
    connection.change(2)
    expect(first?.aborted).toBe(true)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')?.aborted).toBe(false) })
    expect(binding.getSnapshot('space-1')).not.toBe(first)
    expect(calls).toHaveLength(2)
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('stops notifying an observer that unsubscribed', async () => {
    const connection = fakeGeneration(1)
    const { remote } = fakeRemote(async () => ({ ok: true, value: owner }))
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    const listener = vi.fn()
    binding.subscribe(listener)()
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')?.aborted).toBe(false) })
    expect(listener).not.toHaveBeenCalled()
  })

  it('holds no lease while the Connection is unavailable and when the Host reports no owner', async () => {
    const connection = fakeGeneration(undefined)
    const answers: Answer[] = [{ ok: true, value: { owner: null } }]
    const { remote, calls } = fakeRemote(async () => answers[0]!)
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    expect(calls).toHaveLength(0)
    expect(binding.isUnbound?.()).toBe(false)
    connection.change(1)
    await vi.waitFor(() => { expect(calls).toHaveLength(1) })
    await vi.waitFor(() => { expect(binding.isUnbound?.()).toBe(true) })
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    connection.change(undefined)
    expect(calls).toHaveLength(1)
    answers[0] = { ok: true, value: owner }
    connection.change(2)
    await vi.waitFor(() => { expect(binding.isUnbound?.()).toBe(false) })
  })

  it('logs a refused or thrown lookup with its Remote code and keeps the user signed out', async () => {
    const connection = fakeGeneration(1)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answers: (() => Promise<Answer>)[] = [
      async () => ({ ok: false, error: { code: 'gateway/internal', message: 'boom' } }),
      async () => { throw new Error('network down') },
    ]
    const { remote } = fakeRemote(() => answers.shift()!())
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    await vi.waitFor(() => { expect(error).toHaveBeenCalledTimes(1) })
    expect(error.mock.calls[0]?.join(' ')).toContain('gateway/internal')
    expect(binding.isUnbound?.()).toBe(true)
    connection.change(2)
    await vi.waitFor(() => { expect(error).toHaveBeenCalledTimes(2) })
    expect(error.mock.calls[1]?.join(' ')).toContain('network down')
    expect(binding.getSnapshot('space-1')).toBeUndefined()
  })

  it('ignores a late answer for a superseded generation and does not log an aborted lookup', async () => {
    const connection = fakeGeneration(1)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const late = Promise.withResolvers<Answer>()
    const answers = [late.promise, Promise.resolve<Answer>({ ok: true, value: { owner: null } })]
    const { remote, calls } = fakeRemote(() => answers.shift()!)
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    connection.change(2)
    await vi.waitFor(() => { expect(calls).toHaveLength(2) })
    expect(calls[0]?.aborted).toBe(true)
    late.resolve({ ok: true, value: owner })
    await Promise.resolve()
    await Promise.resolve()
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    const rejected = Promise.withResolvers<Answer>()
    const second = fakeRemote(() => rejected.promise)
    const lifetime = new AbortController()
    createLocalOwnerBinding(fakeGeneration(1).generation, second.remote, lifetime.signal)
    lifetime.abort()
    rejected.reject(new Error('aborted lookup'))
    await Promise.resolve()
    await Promise.resolve()
    expect(error).not.toHaveBeenCalled()
  })

  it('ends the lease and stops following the Connection when its lifetime ends', async () => {
    const connection = fakeGeneration(1)
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    const lifetime = new AbortController()
    const binding = createLocalOwnerBinding(connection.generation, remote, lifetime.signal)
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')?.aborted).toBe(false) })
    const lease = binding.getSnapshot('space-1')
    lifetime.abort()
    expect(lease?.aborted).toBe(true)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(connection.listeners.size).toBe(0)
    connection.change(3)
    expect(calls).toHaveLength(1)
  })

  it('treats a binding created after its lifetime ended as signed out', () => {
    const connection = fakeGeneration(1)
    const { remote, calls } = fakeRemote(async () => ({ ok: true, value: owner }))
    const lifetime = new AbortController()
    lifetime.abort()
    const binding = createLocalOwnerBinding(connection.generation, remote, lifetime.signal)
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(calls).toHaveLength(0)
    expect(connection.listeners.size).toBe(0)
  })
})

describe('local owner binding pending lookup', () => {
  it('is pending until the first answer and again while a new generation is looked up', async () => {
    const connection = fakeGeneration(1)
    const { remote } = fakeRemote(async () => ({ ok: true, value: owner }))
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal)
    expect(binding.isPending?.()).toBe(true)
    await vi.waitFor(() => { expect(binding.isPending?.()).toBe(false) })
    connection.change(2)
    expect(binding.isPending?.()).toBe(true)
    await vi.waitFor(() => { expect(binding.isPending?.()).toBe(false) })
  })

  it.each([
    ['the Host binds no owner', async () => ({ ok: true, value: { owner: null } })],
    ['the Host refuses', async () => ({ ok: false, error: { code: 'gateway/internal', message: 'no' } })],
    ['the lookup fails', async () => { throw new Error('offline') }],
  ])('stops being pending when %s', async (_name, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { remote } = fakeRemote(answer as () => Promise<Answer>)
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal)
    expect(binding.isPending?.()).toBe(true)
    await vi.waitFor(() => { expect(binding.isPending?.()).toBe(false) })
  })

  it('ends the wait and tells its observers once the Connection has no state', () => {
    const { remote } = fakeRemote(() => new Promise<Answer>(() => {}))
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(fakeGeneration(1).generation, remote, new AbortController().signal, undefined, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    const observed = vi.fn()
    binding.subscribe(observed)
    expect(binding.isPending?.()).toBe(true)
    state = undefined
    listener?.()
    expect(binding.isPending?.()).toBe(false)
    expect(observed).toHaveBeenCalledOnce()
  })

  it('stops being pending when a reconnection check is refused', async () => {
    const connection = fakeGeneration(1)
    const answers = [
      Promise.resolve<Answer>({ ok: true, value: owner }),
      new Promise<Answer>(() => {}),
      Promise.resolve<Answer>({ ok: false, error: { code: 'gateway/internal', message: 'no' } }),
    ]
    const { remote } = fakeRemote(() => answers.shift()!)
    const watch = vi.fn((_refresh: () => void) => () => {})
    let listener: (() => void) | undefined
    let state: ReturnType<ConnectionHandle['state']['getSnapshot']> = 'connected'
    const binding = createLocalOwnerBinding(connection.generation, remote, new AbortController().signal, watch, {
      getSnapshot: () => state,
      subscribe: (notify) => { listener = notify; return () => { listener = undefined } },
    })
    await vi.waitFor(() => { expect(binding.getPresentation?.('space-1')).toBeDefined() })
    watch.mock.calls[0]![0]()
    connection.change(undefined)
    expect(binding.isPending?.()).toBe(true)
    state = 'connecting'
    listener?.()
    await vi.waitFor(() => { expect(binding.isPending?.()).toBe(false) })
  })

  it('stops being pending when the Host switches Spaces during a lookup', async () => {
    const answers = [Promise.resolve<Answer>({ ok: true, value: owner }), new Promise<Answer>(() => {})]
    const { remote } = fakeRemote(() => answers.shift()!)
    const watch = vi.fn((_refresh: () => void) => () => {})
    const binding = createLocalOwnerBinding(
      fakeGeneration(1).generation, remote, new AbortController().signal, watch, undefined,
      async () => ({ owner: { spaceId: 'space-2' as never, principalId: 'principal-2' as never } }),
    )
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')).toBeDefined() })
    watch.mock.calls[0]![0]()
    expect(binding.isPending?.()).toBe(true)
    await binding.selectSpace?.('space-2')
    expect(binding.isPending?.()).toBe(false)
  })
})

describe('local owner provider', () => {
  it('provides the binding next to the sign-in exchange and withdraws it with the plugin', async () => {
    const ctx = new Context()
    roots.push(ctx)
    installConnection(ctx, { transport: { fetch: async () => new Response(null, { status: 401 }) } })
    const serviceName: string = 'connection'
    const handle = ctx.get(serviceName) as ConnectionHandle | undefined
    if (handle === undefined) throw new Error('fixture requires a Client Connection')
    const localOwner = vi.fn(async (): Promise<Answer> => ({ ok: true, value: owner }))
    ctx.provide('remote.spaceMemberSearch', { search: vi.fn(), localOwner })
    ctx.provide('remote', { $on: () => () => {}, $mount: async () => async () => {}, spaceMemberSearch: { search: vi.fn(), localOwner } })
    const plugin = ctx.plugin({ inject, apply })
    await plugin.await()
    const binding = ctx.get('spaceLocalOwnerBinding')
    if (binding === undefined) throw new Error('local owner binding was not provided')
    expect(binding.getSnapshot('space-1')).toBeUndefined()
    expect(localOwner).not.toHaveBeenCalled()
    handle.registerGenerationSource((signal, ready) => new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
      ready({ home: '/space' })
    }))
    const loop = handle.start({})
    await vi.waitFor(() => { expect(binding.getSnapshot('space-1')?.aborted).toBe(false) })
    const lease = binding.getSnapshot('space-1')
    await plugin.dispose()
    expect(lease?.aborted).toBe(true)
    loop.stop()
  })
})
