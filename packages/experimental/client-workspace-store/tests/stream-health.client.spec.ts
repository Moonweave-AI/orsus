// @vitest-environment jsdom
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { ActivityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceStore } from '../src/client/store.ts'
import { batch, failure, FakeRemote, label } from './fake-remote.client.ts'

const beat = (seq: number) => ({ ...batch(seq, []), beat: true as const })
const confirmation = () => ({ ...batch(0, [], ''), heartbeatMs: 10_000 })

async function live(reconnect?: () => void) {
  const remote = new FakeRemote()
  remote.autoReady = false
  remote.lists.set('person', [])
  remote.lists.set('label', [label('a', 5, 'before')])
  const store = new WorkspaceStore(remote, () => 'req-1', reconnect === undefined ? undefined : { reconnect })
  await store.attach(new AbortController().signal)
  void store.load('label')
  await vi.advanceTimersByTimeAsync(0)
  remote.generations[0]!.push(confirmation())
  await vi.advanceTimersByTimeAsync(0)
  return { remote, store }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('change stream health', () => {
  it('restarts only a silent stream, asks for a new connection when the replacement stays silent, and waits longer each time', async () => {
    const reconnect = vi.fn()
    const { remote, store } = await live(reconnect)
    await vi.advanceTimersByTimeAsync(20_000)
    remote.generations[0]!.push(beat(0))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(remote.restarts).toBe(0)
    expect(store.getState().link).toBe('live')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(remote.restarts).toBe(1)
    expect(reconnect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reconnect).toHaveBeenCalledTimes(1)
    expect(store.getState().link).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(reconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote.restarts).toBe(2)
    expect(reconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reconnect).toHaveBeenCalledTimes(2)
    await store.dispose()
  })

  it('stays on the connection when the restarted stream confirms', async () => {
    const reconnect = vi.fn()
    const { remote, store } = await live(reconnect)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(remote.generations).toHaveLength(2)
    remote.generations[1]!.push(confirmation())
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().link).toBe('live')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(remote.restarts).toBe(2)
    expect(reconnect).not.toHaveBeenCalled()
    await store.dispose()
  })

  it('asks for a new connection at once when the Host does not answer a read either', async () => {
    const reconnect = vi.fn()
    const { remote, store } = await live(reconnect)
    remote.query = () => failure()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reconnect).toHaveBeenCalledTimes(1)
    expect(remote.restarts).toBe(0)
    await store.dispose()
  })

  it('leaves a quiet stream of a Host that sends no beats alone', async () => {
    const reconnect = vi.fn()
    const { remote, store } = await live(reconnect)
    remote.generations[0]!.push(batch(0, [], ''))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reconnect).not.toHaveBeenCalled()
    await store.dispose()
  })

  it('counts a stream that never confirms as dead', async () => {
    const reconnect = vi.fn()
    const remote = new FakeRemote()
    remote.autoReady = false
    const store = new WorkspaceStore(remote, () => 'req-1', { reconnect })
    await store.attach(new AbortController().signal)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(remote.restarts).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reconnect).toHaveBeenCalledTimes(1)
    await store.dispose()
  })

  it('opens a stream that ended for good again with growing pauses and fetches what was missed', async () => {
    const { remote, store } = await live()
    remote.lists.set('label', [label('a', 6, 'after')])
    remote.generations[0]!.fail(new Error('terminal'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().link).toBe('closed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(remote.generations).toHaveLength(2)
    remote.generations[1]!.fail(new Error('terminal'))
    await vi.advanceTimersByTimeAsync(1999)
    expect(remote.generations).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.generations).toHaveLength(3)
    remote.generations[2]!.push(confirmation())
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().link).toBe('live')
    expect(store.getState().linkError).toBeUndefined()
    expect(store.find('label', 'a')?.name).toBe('after')
    await store.dispose()
  })

  it('takes a lower revision from a restarted Host', async () => {
    const { remote, store } = await live()
    remote.lists.set('label', [label('a', 1, 'restarted')])
    remote.generations[0]!.push(confirmation())
    await vi.advanceTimersByTimeAsync(0)
    expect(store.find('label', 'a')?.name).toBe('restarted')
    await store.dispose()
  })
})

describe('a call the Host did not decide', () => {
  it('names the Host error when the Host still answers reads', async () => {
    const reconnect = vi.fn()
    const { store } = await live(reconnect)
    expect(await store.act('label.delete', { id: 'a' })).toMatchObject({
      status: 'unavailable', reason: { key: 'workspace.unavailable', params: { code: 'gateway/internal', hostError: 'scripted' } },
    })
    expect(reconnect).not.toHaveBeenCalled()
    await store.dispose()
  })

  it('reads as a lost connection when the following read fails too, and asks for a new one', async () => {
    const reconnect = vi.fn()
    const { remote, store } = await live(reconnect)
    remote.query = () => failure()
    const result = await store.act('label.delete', { id: 'a' })
    expect(result).toMatchObject({ status: 'unavailable', reason: { params: { code: 'gateway/internal' } } })
    expect(!result.ok && result.status === 'unavailable' && result.reason.params).toEqual({ code: 'gateway/internal' })
    expect(reconnect).toHaveBeenCalledTimes(1)
    await store.dispose()
  })

  it('keeps a cancelled call free of a Host error', async () => {
    const { remote, store } = await live()
    remote.act = () => ({ ok: false, error: new RemoteError('gateway/cancelled', 'cancelled', {}) })
    const result = await store.act('label.delete', { id: 'a' })
    expect(!result.ok && result.status === 'unavailable' && result.reason.params).toEqual({ code: 'gateway/cancelled' })
    await store.dispose()
  })
})

describe('a short interruption', () => {
  async function graced() {
    const remote = new FakeRemote()
    remote.lists.set('person', [])
    const store = new WorkspaceStore(remote, () => 'req-1', { lossNoticeMs: 5000 })
    await store.attach(new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    const links: string[] = []
    store.subscribe(() => { links.push(store.getState().link) })
    return { remote, store, links, drop: () => { remote.options[0]!.carrierFailed?.(new Error('dropped')) } }
  }

  it('is not announced, and a loss that lasts is', async () => {
    const { store, links, drop } = await graced()
    drop()
    await vi.advanceTimersByTimeAsync(4999)
    expect(links).not.toContain('reconnecting')
    expect(store.getState().link).toBe('live')
    await vi.advanceTimersByTimeAsync(1)
    expect(store.getState().link).toBe('reconnecting')
    await store.dispose()
    expect(store.getState().link).toBe('closed')
  })

  it('sends an action with a request id again until the Host is reached, and repeats no other', async () => {
    const { remote, store } = await graced()
    let reached = false
    const reads = remote.query
    remote.query = request => reached ? reads(request) : failure()
    remote.act = () => reached
      ? { ok: true, value: { ok: true, id: ActivityId('sent'), value: null, patches: [], undoable: false } }
      : failure()
    const other = await store.act('label.create', { name: 'x' })
    expect(other).toMatchObject({ ok: false, status: 'unavailable' })
    expect(remote.acts).toHaveLength(1)

    const sent = store.act('message.send', { requestId: 'r', body: 'kept' })
    await vi.advanceTimersByTimeAsync(2000)
    reached = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(await sent).toMatchObject({ ok: true })
    expect(remote.acts.slice(1).map(request => request.input)).toEqual(Array(4).fill({ requestId: 'r', body: 'kept' }))
    await store.dispose()
  })
})

describe('a connection dropped under a call', () => {
  const me = { id: 'me' as never, rev: 1, kind: 'human', name: 'Mika', status: 'active', self: true } as never

  async function signedIn() {
    const remote = new FakeRemote()
    remote.lists.set('person', [me])
    remote.lists.set('label', [label('a', 5, 'kept')])
    const store = new WorkspaceStore(remote, () => 'req-1')
    const lease = new AbortController()
    await store.attach(lease.signal)
    void store.load('person')
    void store.load('label')
    await vi.advanceTimersByTimeAsync(0)
    return { remote, store, lease }
  }

  it('reports that the result of an action it cut is unknown', async () => {
    const { remote, store, lease } = await signedIn()
    let cut!: () => void
    remote.act = () => new Promise((resolve) => { cut = () => { resolve(failure()) } })
    const acting = store.act('rename', { id: 'a' })
    lease.abort()
    void store.hold()
    cut()
    await expect(acting).resolves.toMatchObject({ ok: false, reason: { params: { resultUnknown: 'true' } } })
    await store.dispose()
  })

  it('keeps the rows while the member cannot be looked up, also when the connection drops again', async () => {
    const { remote, store, lease } = await signedIn()
    lease.abort()
    await store.hold()
    const answered = remote.query
    remote.query = () => failure()
    const second = new AbortController()
    const attaching = store.attach(second.signal)
    await vi.advanceTimersByTimeAsync(1000)
    expect(store.all('label')).toHaveLength(1)
    second.abort()
    void store.hold()
    await vi.advanceTimersByTimeAsync(1000)
    await attaching
    expect(store.all('label')).toHaveLength(1)

    remote.query = answered
    await store.attach(new AbortController().signal)
    expect(store.all('label')).toHaveLength(1)
    await store.dispose()
  })
})
