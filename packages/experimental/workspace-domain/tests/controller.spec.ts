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
  it('streams batches of the caller\'s Space with each entity as the caller may read it', async () => {
    const { controller, domain, owner, human, stranger, other, space } = await fixture()
    const ended = new AbortController()
    const stream = controller.watch(ended.signal)[Symbol.asyncIterator]()
    const first = stream.next()
    await domain.act('label.create', { name: 'x', id: 'l1' }, human(stranger, other.id))
    await domain.act('note.write', { id: 'shown', text: 'visible' }, human(owner))
    const one = (await first).value as WorkspaceChange
    expect(one.spaceId).toBe(space.id)
    expect(one.patches).toEqual([{ kind: 'note', id: 'shown', rev: 1, op: 'put', value: { id: 'shown', rev: 1, text: 'visible' } }])
    const second = stream.next()
    await domain.act('note.drop', { id: 'shown' }, human(owner))
    expect(((await second).value as WorkspaceChange).patches).toEqual([{ kind: 'note', id: 'shown', rev: 2, op: 'drop' }])
    const last = stream.next()
    ended.abort()
    expect((await last).done).toBe(true)
  })

  it('drops patches the caller may not read, including kinds without an owner', async () => {
    const { controller, domain, owner, human } = await fixture()
    const stream = controller.watch(new AbortController().signal)[Symbol.asyncIterator]()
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
    const ends = stream.next()
    peer.member = undefined
    await domain.act('label.create', { name: 'n', id: 'l11' }, human(owner))
    expect((await ends).done).toBe(true)
    const again = await fixture()
    const failing = again.controller.watch(new AbortController().signal)[Symbol.asyncIterator]().next()
    vi.spyOn(again.domain, 'get').mockImplementation(() => { throw new Error('read failed') })
    await again.domain.act('label.create', { name: 'l', id: 'boom' }, again.human(again.owner))
    await expect(failing).rejects.toThrow('read failed')
  })
})
