/** The `workspace` Remote namespace: actor from the transport Peer, per-viewer hydration, and the stream. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId, type WorkspaceChange } from '../src/index.ts'
import { registerNotes, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture(signedInAs: 'owner' | 'member' | 'none' = 'owner') {
  const host = await setup()
  hosts.push(host)
  const notes = registerNotes(host)
  const principal = signedInAs === 'owner' ? host.owner : host.member
  const peer = { member: signedInAs === 'none' ? undefined : { spaceId: host.space.id, principalId: principal } }
  host.setInvocation({ peer })
  const controller = host.ctx.workspace
  const signal = () => new AbortController().signal
  return { ...host, notes, controller, signal, peer }
}

describe('unary calls', () => {
  it('serves queries, reads, actions, undo, and activity as the authenticated member', async () => {
    const { controller, signal, owner } = await fixture()
    const created = await controller.act({ name: 'label.create', input: { name: 'Bug', id: 'l1' } }, signal())
    expect(created).toMatchObject({ ok: true, value: { id: 'l1', rev: 1 } })
    await expect(controller.get({ kind: 'label', id: EntityId('l1') }, signal())).resolves.toMatchObject({ name: 'Bug' })
    await expect(controller.get({ kind: 'label', id: EntityId('none') }, signal())).resolves.toBeNull()
    await expect(controller.query({ kind: 'label' }, signal())).resolves.toMatchObject({ items: [{ id: 'l1' }] })
    await expect(controller.query({ kind: 'label', filter: { where: { name: 'x' } } }, signal())).resolves.toMatchObject({ items: [] })
    const page = await controller.activity({}, signal())
    expect(page.items[0]).toMatchObject({ op: 'label.create', actor: { kind: 'human', id: owner } })
    expect(created.ok && created.undo).toBeTruthy()
    if (!created.ok) throw new Error('unreachable')
    await expect(controller.undo({ activityId: created.id, requestId: 'r1' }, signal())).resolves.toMatchObject({ ok: true })
    await expect(controller.undo({ activityId: created.id }, signal())).resolves.toMatchObject({ ok: false, status: 'invalid' })
  })

  it('passes force through to the action', async () => {
    const { controller, signal, notes } = await fixture()
    notes.used.add('n1')
    await expect(controller.act({ name: 'note.touch', input: { id: 'n1' } }, signal())).resolves.toMatchObject({ status: 'in-use' })
    await expect(controller.act({ name: 'note.touch', input: { id: 'n1' }, force: true }, signal())).resolves.toMatchObject({ ok: true })
  })

  it('maps an unknown kind to a typed Remote error', async () => {
    const { controller, signal } = await fixture()
    await expect(controller.query({ kind: 'nope' }, signal())).rejects.toMatchObject({ code: 'workspace/unknown-kind', details: { kind: 'nope' } })
    await expect(controller.get({ kind: 'nope', id: EntityId('x') }, signal())).rejects.toMatchObject({ code: 'workspace/unknown-kind' })
  })

  it('rethrows other read failures', async () => {
    const { controller, signal, domain } = await fixture()
    vi.spyOn(domain, 'query').mockImplementation(() => { throw new Error('boom') })
    await expect(controller.query({ kind: 'label' }, signal())).rejects.toThrow('boom')
  })

  it('refuses calls without a verified Space member, and aborted calls', async () => {
    const none = await fixture('none')
    const signal = () => new AbortController().signal
    await expect(none.controller.query({ kind: 'label' }, signal())).rejects.toMatchObject({ code: 'workspace/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
    none.setInvocation(undefined)
    await expect(none.controller.act({ name: 'x', input: {} }, signal())).rejects.toMatchObject({ code: 'workspace/unauthenticated', details: { reason: 'invocation context is missing' } })
    const aborted = new AbortController()
    aborted.abort()
    for (const call of [
      () => none.controller.query({ kind: 'label' }, aborted.signal), () => none.controller.get({ kind: 'label', id: EntityId('x') }, aborted.signal),
      () => none.controller.act({ name: 'x', input: {} }, aborted.signal), () => none.controller.undo({ activityId: 'x' }, aborted.signal),
      () => none.controller.activity({}, aborted.signal),
    ]) await expect(call()).rejects.toBeDefined()
    await expect(none.controller.watch(aborted.signal)[Symbol.asyncIterator]().next()).rejects.toBeDefined()
  })
})

describe('change stream', () => {
  it('confirms the subscription before delivering a change committed during the initial read', async () => {
    const { controller, domain, owner, human, space } = await fixture()
    const ended = new AbortController()
    const stream = controller.watch(ended.signal)[Symbol.asyncIterator]()
    try {
      const first = stream.next()
      await expect(controller.query({ kind: 'note' }, ended.signal)).resolves.toMatchObject({ items: [] })
      await domain.act('note.write', { id: 'during-read', text: 'visible' }, human(owner))
      expect(await first).toEqual({ done: false, value: { spaceId: space.id, epoch: '', seq: 0, patches: [], heartbeatMs: 10_000 } })
      expect(await stream.next()).toMatchObject({ done: false, value: {
        seq: 1, patches: [{ id: 'during-read', op: 'put', value: { text: 'visible' } }],
      } })
    } finally {
      ended.abort()
      await stream.return?.()
    }
  })

  it('beats while nothing changes, repeating the last position', async () => {
    const { controller, domain, owner, human } = await fixture()
    const ended = new AbortController()
    const stream = controller.watch(ended.signal)[Symbol.asyncIterator]()
    vi.useFakeTimers()
    try {
      await stream.next()
      const change = stream.next()
      await domain.act('note.write', { id: 'first', text: 'one' }, human(owner))
      const first = (await change).value as { epoch: string; seq: number }
      const quiet = stream.next()
      await vi.advanceTimersByTimeAsync(10_000)
      expect((await quiet).value).toMatchObject({ epoch: first.epoch, seq: first.seq, patches: [], beat: true })
    } finally {
      vi.useRealTimers()
      ended.abort()
      await stream.return?.()
    }
  })

  it('beats on time while changes the caller may not read keep arriving', async () => {
    const { controller, domain, space } = await fixture()
    // After the fixture, which leaves only the date faked.
    vi.useFakeTimers()
    const live: Array<(change: WorkspaceChange) => void> = []
    vi.spyOn(domain, 'watch').mockImplementation((listener) => { live.push(listener); return () => {} })
    const stream = controller.watch(new AbortController().signal)[Symbol.asyncIterator]()
    await stream.next()
    let beat: WorkspaceChange | undefined
    void stream.next().then((frame) => { beat = frame.value as WorkspaceChange })
    // A patch of a kind without an owner is left out, so these changes yield no frame.
    for (let passed = 0; passed < 10_000; passed += 2_000) {
      await vi.advanceTimersByTimeAsync(2_000)
      live[0]!({ spaceId: space.id, epoch: 'e', seq: 1, patches: [{ op: 'put', kind: 'nobody', id: EntityId('x'), rev: 1 }] })
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(beat).toMatchObject({ patches: [], beat: true })
  })

  it('releases its listeners when the call is cancelled after the confirmation, and numbers each subscription from 1', async () => {
    const { controller, domain, owner, human } = await fixture()
    const stops: Array<ReturnType<typeof vi.fn>> = []
    const watch = domain.watch.bind(domain)
    vi.spyOn(domain, 'watch').mockImplementation((listener) => {
      const stop = vi.fn(watch(listener))
      stops.push(stop)
      return stop
    })
    const first = new AbortController()
    const stream = controller.watch(first.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ seq: 0, epoch: '', patches: [] })
    const waiting = stream.next()
    first.abort()
    expect(await waiting).toEqual({ done: true, value: undefined })
    expect(stops[0]).toHaveBeenCalledTimes(1)
    await domain.act('note.write', { id: 'after-cancel', text: 'unseen' }, human(owner))

    const second = new AbortController()
    const again = controller.watch(second.signal)[Symbol.asyncIterator]()
    try {
      expect((await again.next()).value).toMatchObject({ seq: 0 })
      const next = again.next()
      await domain.act('note.write', { id: 'resubscribed', text: 'seen' }, human(owner))
      expect(await next).toMatchObject({ value: { seq: 1, patches: [{ id: 'resubscribed' }] } })
    } finally {
      second.abort()
      await again.return?.()
    }
  })

  it('streams batches of the caller\'s Space with each entity as the caller may read it', async () => {
    const { controller, domain, owner, human, stranger, other, space } = await fixture()
    const ended = new AbortController()
    const stream = controller.watch(ended.signal)[Symbol.asyncIterator]()
    await stream.next()
    const first = stream.next()
    await domain.act('label.create', { name: 'x', id: 'l1' }, human(stranger, other.id))
    await domain.act('note.write', { id: 'shown', text: 'visible' }, human(owner))
    const one = (await first).value as WorkspaceChange
    expect(one.spaceId).toBe(space.id)
    expect(one.patches).toEqual([{ kind: 'note', id: 'shown', rev: 1, op: 'put', value: { id: 'shown', rev: 1, text: 'visible' } }])
    const second = stream.next()
    await domain.act('note.drop', { id: 'shown' }, human(owner))
    expect(((await second).value as WorkspaceChange).patches).toEqual([{ kind: 'note', id: 'shown', rev: 2, op: 'drop' }])
    const third = stream.next()
    // Nothing is sent for an entity this caller cannot read, unless the change took the right to read it away.
    domain.announce(space.id, [{ kind: 'note', id: EntityId('hidden'), rev: 3, op: 'put' }])
    domain.announce(space.id, [{ kind: 'note', id: EntityId('withdrawn'), rev: 4, op: 'put', access: true }])
    expect(((await third).value as WorkspaceChange).patches).toEqual([{ kind: 'note', id: 'withdrawn', rev: 4, op: 'drop' }])
    const last = stream.next()
    ended.abort()
    expect((await last).done).toBe(true)
  })

  it('drops patches the caller may not read, including kinds without an owner', async () => {
    const { controller, domain, owner, human } = await fixture()
    const stream = controller.watch(new AbortController().signal)[Symbol.asyncIterator]()
    await stream.next()
    const next = stream.next()
    const get = vi.spyOn(domain, 'get').mockReturnValueOnce(undefined)
    await domain.act('note.write', { id: 'hidden', text: 'secret' }, human(owner))
    get.mockRestore()
    await domain.act('ghost.make', {}, human(owner))
    await domain.act('label.create', { name: 'l', id: 'visible' }, human(owner))
    const first = (await next).value as WorkspaceChange
    expect(first.patches).toMatchObject([{ id: 'visible' }])
    expect(first.seq).toBe(1)
    const second = stream.next()
    await domain.act('label.create', { name: 'l2', id: 'visible-2' }, human(owner))
    const nextBatch = (await second).value as WorkspaceChange
    expect(nextBatch.patches).toMatchObject([{ id: 'visible-2' }])
    expect(nextBatch.seq).toBe(2)
  })

  it('ends when the member loses access, and rethrows read failures', async () => {
    const { controller, domain, owner, human, peer } = await fixture()
    const stream = controller.watch(new AbortController().signal)[Symbol.asyncIterator]()
    await stream.next()
    const ends = stream.next()
    peer.member = undefined
    await domain.act('label.create', { name: 'n', id: 'l11' }, human(owner))
    expect((await ends).done).toBe(true)
    const again = await fixture()
    const failedStream = again.controller.watch(new AbortController().signal)[Symbol.asyncIterator]()
    await failedStream.next()
    const failing = failedStream.next()
    vi.spyOn(again.domain, 'get').mockImplementation(() => { throw new Error('read failed') })
    await again.domain.act('label.create', { name: 'l', id: 'boom' }, again.human(again.owner))
    await expect(failing).rejects.toThrow('read failed')
  })
})
