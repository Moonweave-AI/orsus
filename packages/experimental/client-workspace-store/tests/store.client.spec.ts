/** Cache ordering, reload, reconnect, action results, undo, projections, and disposal against a scripted Remote. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ActivityId, ApprovalItemId, EntityId, type ActResult, type EntityPatch, type WorkspaceChange, type WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { createWorkspaceStore, type WorkspaceStore } from '../src/client/store.ts'
import type { LabelEntity } from '../src/client/types.ts'
import { batch, CarrierDrop, entity, failure, FakeRemote, label } from './fake-remote.client.ts'

const open: AbortController[] = []
const stores: WorkspaceStore[] = []
afterEach(async () => {
  for (const lease of open.splice(0)) lease.abort()
  await Promise.all(stores.splice(0).map(store => store.dispose()))
})

function setup(labels = [label('a', 1), label('b', 1)]): { remote: FakeRemote; store: WorkspaceStore } {
  const remote = new FakeRemote()
  remote.lists.set('label', labels)
  let issued = 0
  const store = createWorkspaceStore(remote, () => `req-${++issued}`)
  stores.push(store)
  return { remote, store }
}

async function attach(store: WorkspaceStore): Promise<AbortController> {
  const lease = new AbortController()
  open.push(lease)
  await store.attach(lease.signal)
  return lease
}

const put = (id: string, rev: number, name = id, withValue = true): EntityPatch => ({
  kind: 'label', id: EntityId(id), rev, op: 'put', ...withValue ? { value: label(id, rev, name) } : {},
})
const drop = (id: string, rev: number): EntityPatch => ({ kind: 'label', id: EntityId(id), rev, op: 'drop' })
const names = (store: WorkspaceStore): string[] => store.all('label').map(entity => `${entity.id}@${entity.rev}:${entity.name}`)
const settled = (store: WorkspaceStore): Promise<void> => vi.waitFor(() => { expect(store.getState().link).toBe('live') })
const applied = (remote: FakeRemote, generation: number, change: WorkspaceChange): void => { remote.generations[generation]!.push(change) }

/** A started store with the label kind loaded and the first stream generation live. */
async function live(): Promise<{ remote: FakeRemote; store: WorkspaceStore; lease: AbortController }> {
  const { remote, store } = setup()
  await store.load('label')
  const lease = await attach(store)
  await settled(store)
  return { remote, store, lease }
}

describe('loading', () => {
  it('reports idle until requested, then loading and ready with the Host order across pages', async () => {
    const { remote, store } = setup([label('a', 1), label('b', 2), label('c', 3)])
    remote.pageSize = 2
    expect(store.view('label')).toMatchObject({ status: 'idle', items: [] })
    const states: string[] = []
    store.subscribe(() => { states.push(store.view('label').status) })
    await attach(store)
    await settled(store)
    const loading = store.load('label')
    expect(store.view('label')).toMatchObject({ status: 'loading', refreshing: false })
    await loading
    expect(store.view('label')).toMatchObject({ status: 'ready', refreshing: false })
    expect(names(store)).toEqual(['a@1:a', 'b@2:b', 'c@3:c'])
    expect(remote.queries.filter(query => query.cursor !== undefined)).toEqual([{ kind: 'label', cursor: 'b' }])
    expect(store.find('label', 'b')?.rev).toBe(2)
    expect(store.find('label', 'zz')).toBeUndefined()
    expect(states).toContain('loading')
  })

  it('shares one load between callers and skips a kind that is ready', async () => {
    const { remote, store } = setup()
    await attach(store)
    const first = store.load('label')
    expect(store.load('label')).toBe(first)
    await first
    await store.load('label')
    await vi.waitFor(() => { expect(remote.queries.filter(query => query.cursor === undefined).length).toBeGreaterThan(0) })
    const count = remote.queries.length
    await store.load('label')
    expect(remote.queries).toHaveLength(count)
  })

  it('records the failure on the kind, keeps its items, and retries on the next load', async () => {
    const { remote, store } = setup()
    await attach(store)
    await store.load('label')
    remote.query = () => failure()
    await store.refetch('label')
    expect(store.view('label')).toMatchObject({ status: 'error', error: { code: 'gateway/internal' } })
    expect(store.all('label')).toHaveLength(2)
    const next = vi.fn()
    remote.query = () => { next(); return { ok: true, value: { items: [label('a', 3)], nextCursor: null } } }
    await store.load('label')
    expect(next).toHaveBeenCalled()
    expect(store.view('label')).toMatchObject({ status: 'ready' })
    expect(store.view('label').error).toBeUndefined()
    expect(names(store)).toEqual(['a@3:a'])
  })

  it('reports a kind no owner serves as an error view', async () => {
    const { store } = setup()
    await attach(store)
    await store.load('nothing' as 'label')
    expect(store.view('nothing' as 'label')).toMatchObject({ status: 'error', error: { code: 'gateway/bad-request' } })
  })

  it('waits for a member lease before loading a requested kind', async () => {
    const { remote, store } = setup()
    await store.load('label')
    expect(store.view('label').status).toBe('idle')
    expect(remote.queries).toEqual([])
    await attach(store)
    await vi.waitFor(() => { expect(store.view('label').status).toBe('ready') })
  })

  it('shows existing items while a reload runs', async () => {
    const { remote, store } = await live()
    const gate = Promise.withResolvers<undefined>()
    remote.query = async () => { await gate.promise; return { ok: true, value: { items: [label('a', 5)], nextCursor: null } } }
    const reload = store.refetch('label')
    expect(store.view('label')).toMatchObject({ status: 'ready', refreshing: true })
    gate.resolve(undefined)
    await reload
    expect(store.view('label').refreshing).toBe(false)
  })

  it('lets a newer load supersede one in flight', async () => {
    const { remote, store } = await live()
    const first = Promise.withResolvers<undefined>()
    let calls = 0
    remote.query = async () => {
      calls++
      if (calls === 1) await first.promise
      return { ok: true, value: { items: [label('a', calls)], nextCursor: null } }
    }
    const older = store.refetch('label')
    const newer = store.refetch('label')
    first.resolve(undefined)
    await Promise.all([older, newer])
    expect(names(store)).toEqual(['a@2:a'])
  })

  it('resolves a superseded load once the instance that replaced it was detached', async () => {
    const { remote, store, lease } = await live()
    const gate = Promise.withResolvers<undefined>()
    remote.query = async () => { await gate.promise; return { ok: true, value: { items: [], nextCursor: null } } }
    const pending = store.refetch('label')
    lease.abort()
    await vi.waitFor(() => { expect(store.getState().link).toBe('idle') })
    gate.resolve(undefined)
    await pending
    expect(store.view('label').status).toBe('idle')
  })
})

describe('change stream', () => {
  it('caches the default team provisioned during the initial query alongside its first role', async () => {
    const remote = new FakeRemote()
    remote.autoReady = false
    remote.lists.set('team', [])
    remote.lists.set('role', [])
    const team = { id: EntityId('default-team'), rev: 2, name: '默认', isDefault: true }
    const role = { id: EntityId('first-role'), rev: 2, name: 'Release captain', team: team.id }
    const query = remote.query
    remote.query = (request) => {
      const snapshot = query(request)
      if (request.kind === 'team' && remote.lists.get('team')?.length === 0) {
        remote.lists.set('team', [team])
        remote.generations[0]?.push(batch(1, [{ kind: 'team', id: team.id, rev: team.rev, op: 'put', value: team }]))
      }
      return snapshot
    }
    remote.act = () => {
      remote.lists.set('role', [role])
      return { ok: true, value: {
        ok: true, id: ActivityId('created-role'), value: role.id,
        patches: [{ kind: 'role', id: role.id, rev: role.rev, op: 'put' }],
      } }
    }
    const store = createWorkspaceStore(remote, () => 'req-1', { preloadKinds: ['team', 'role'] })
    stores.push(store)

    await attach(store)
    expect(store.getState().link).toBe('connecting')
    expect(remote.queries).toEqual([])
    applied(remote, 0, batch(0, [], ''))
    await settled(store)
    await expect(store.act('createRole', { name: role.name })).resolves.toMatchObject({ ok: true })

    expect(store.getState().kinds['team']?.items).toEqual([team])
    expect(store.getState().kinds['role']?.items).toEqual([role])
    expect(remote.queries.map(query => query.kind)).toEqual(['team', 'role'])
  })

  it('applies newer revisions in order and ignores older and duplicate ones', async () => {
    const { remote, store } = await live()
    applied(remote, 0, batch(1, [put('a', 3, 'three'), put('c', 1)]))
    applied(remote, 0, batch(2, [put('a', 2, 'two')]))
    applied(remote, 0, batch(2, [put('c', 9, 'dup')]))
    applied(remote, 0, batch(3, [put('d', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'd')).toBeDefined() })
    expect(names(store)).toEqual(['a@3:three', 'b@1:b', 'c@1:c', 'd@1:d'])
    expect(remote.accepted.length).toBeGreaterThan(0)
  })

  it('removes dropped entities and does not resurrect them from an older put', async () => {
    const { remote, store } = await live()
    applied(remote, 0, batch(1, [drop('a', 2)]))
    applied(remote, 0, batch(2, [put('a', 1, 'late')]))
    applied(remote, 0, batch(3, [put('z', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'z')).toBeDefined() })
    expect(store.find('label', 'a')).toBeUndefined()
    applied(remote, 0, batch(4, [put('a', 4, 'restored')]))
    await vi.waitFor(() => { expect(store.find('label', 'a')?.rev).toBe(4) })
  })

  it('ignores patches for a kind nobody requested and for an unknown drop', async () => {
    const { remote, store } = await live()
    applied(remote, 0, batch(1, [{ kind: 'goal', id: EntityId('g'), rev: 1, op: 'put', value: label('g', 1) }, drop('nope', 3), put('z', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'z')).toBeDefined() })
    expect(store.getState().kinds).not.toHaveProperty('goal')
    expect(store.all('label')).toHaveLength(3)
  })

  it('fetches a put that arrives without its entity, and drops it when the Host no longer serves it', async () => {
    const { remote, store } = await live()
    remote.lists.get('label')!.push(label('n', 4, 'fetched'))
    applied(remote, 0, batch(1, [put('n', 4, 'n', false)]))
    await vi.waitFor(() => { expect(store.find('label', 'n')?.name).toBe('fetched') })
    remote.lists.set('label', remote.lists.get('label')!.filter(entity => entity.id !== 'a'))
    applied(remote, 0, batch(2, [put('a', 2, 'a', false)]))
    await vi.waitFor(() => { expect(store.find('label', 'a')).toBeUndefined() })
  })

  it('reloads the kind when that fetch fails', async () => {
    const { remote, store } = await live()
    remote.get = () => failure()
    remote.lists.get('label')!.push(label('n', 4))
    const before = remote.queries.length
    applied(remote, 0, batch(1, [put('n', 4, 'n', false)]))
    await vi.waitFor(() => { expect(store.find('label', 'n')).toBeDefined() })
    expect(remote.queries.length).toBeGreaterThan(before)
  })

  it('does not reload after a cancelled fetch', async () => {
    const { remote, store, lease } = await live()
    const gate = Promise.withResolvers<undefined>()
    remote.get = async () => { await gate.promise; return failure('gateway/cancelled') }
    applied(remote, 0, batch(1, [put('n', 4, 'n', false)]))
    await vi.waitFor(() => { expect(remote.gets).toHaveLength(1) })
    const before = remote.queries.length
    lease.abort()
    await vi.waitFor(() => { expect(store.getState().link).toBe('idle') })
    gate.resolve(undefined)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(remote.queries).toHaveLength(before)
  })

  it('reloads on a gap, a new epoch, and a first batch that is not the first of its epoch', async () => {
    const { remote, store } = await live()
    const count = (): number => remote.queries.length
    let seen = count()
    applied(remote, 0, batch(1, [put('c', 1)]))
    applied(remote, 0, batch(2, [put('d', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'd')).toBeDefined() })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(count()).toBe(seen)
    applied(remote, 0, batch(4, [put('e', 1)]))
    await vi.waitFor(() => { expect(count()).toBeGreaterThan(seen) })
    seen = count()
    applied(remote, 0, batch(1, [put('f', 1)], 'e2'))
    await vi.waitFor(() => { expect(count()).toBeGreaterThan(seen) })
  })

  it('closes the link when the Host ends the stream', async () => {
    const { remote, store } = await live()
    remote.generations[0]!.end()
    await vi.waitFor(() => { expect(store.getState()).toMatchObject({ link: 'closed', linkError: { message: 'The workspace change stream ended.' } }) })
  })

  it('treats a first batch after a generation opens that does not start the epoch as missed changes', async () => {
    const { remote, store } = await live()
    const seen = remote.queries.length
    remote.lists.get('label')!.push(label('c', 1))
    applied(remote, 0, batch(7, [put('c', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'c')).toBeDefined() })
    await vi.waitFor(() => { expect(remote.queries.length).toBeGreaterThan(seen) })
  })

  it('coalesces reloads that arrive while one runs', async () => {
    const { remote, store } = await live()
    const gate = Promise.withResolvers<undefined>()
    let calls = 0
    remote.query = async () => {
      calls++
      if (calls === 1) await gate.promise
      return { ok: true, value: { items: [label('a', calls)], nextCursor: null } }
    }
    const first = store.refetch()
    const second = store.refetch()
    gate.resolve(undefined)
    await Promise.all([first, second])
    expect(calls).toBe(2)
    expect(store.find('label', 'a')?.rev).toBe(2)
  })

  it('keeps entities a patch changed during a load and entities newer than the loaded copy', async () => {
    const { remote, store } = await live()
    const gate = Promise.withResolvers<undefined>()
    remote.query = async () => {
      await gate.promise
      return { ok: true, value: { items: [label('a', 1, 'stale'), label('b', 1), label('gone', 2)], nextCursor: null } }
    }
    const reload = store.refetch('label')
    applied(remote, 0, batch(1, [put('a', 5, 'newer'), put('fresh', 1), drop('gone', 3)]))
    await vi.waitFor(() => { expect(store.find('label', 'fresh')).toBeDefined() })
    gate.resolve(undefined)
    await reload
    expect(names(store)).toEqual(['a@5:newer', 'b@1:b', 'fresh@1:fresh'])
  })

  it('reconnects: the carrier drop is visible, the replacement generation reloads, and the cache converges', async () => {
    const { remote, store } = await live()
    remote.lists.set('label', [label('a', 7, 'after outage')])
    remote.generations[0]!.fail(new CarrierDrop('lost'))
    await vi.waitFor(() => { expect(remote.generations).toHaveLength(2) })
    await settled(store)
    expect(names(store)).toEqual(['a@7:after outage'])
    applied(remote, 1, batch(1, [put('b', 1)], 'e2'))
    await vi.waitFor(() => { expect(store.find('label', 'b')).toBeDefined() })
  })

  it('waits for the replacement generation to confirm its subscription before reloading after a reconnect', async () => {
    const { remote, store } = await live()
    remote.autoReady = false
    const seen = remote.queries.length
    remote.lists.set('label', [label('a', 8, 'confirmed later')])
    remote.generations[0]!.fail(new CarrierDrop('lost'))
    await vi.waitFor(() => { expect(remote.generations).toHaveLength(2) })
    await vi.waitFor(() => { expect(store.getState().link).toBe('connecting') })
    expect(remote.queries).toHaveLength(seen)
    applied(remote, 1, batch(0, [], ''))
    await settled(store)
    expect(remote.queries.length).toBeGreaterThan(seen)
    expect(names(store)).toEqual(['a@8:confirmed later'])
    applied(remote, 1, batch(1, [put('c', 1)], 'e2'))
    await vi.waitFor(() => { expect(store.find('label', 'c')).toBeDefined() })
  })

  it('reloads again on a repeated confirmation and keeps the next batch in order', async () => {
    const { remote, store } = await live()
    applied(remote, 0, batch(1, [put('c', 1)], 'e1'))
    await vi.waitFor(() => { expect(store.find('label', 'c')).toBeDefined() })
    const seen = remote.queries.length
    remote.lists.set('label', [label('a', 1), label('b', 1), label('c', 1), label('d', 1)])
    applied(remote, 0, batch(0, [], ''))
    await vi.waitFor(() => { expect(remote.queries.length).toBeGreaterThan(seen) })
    await vi.waitFor(() => { expect(store.find('label', 'd')).toBeDefined() })
    applied(remote, 0, batch(1, [put('c', 2, 'again')], 'e1'))
    await vi.waitFor(() => { expect(store.find('label', 'c')?.name).toBe('again') })
  })

  it('stops the confirmation reload when the store is disposed and stays unavailable', async () => {
    const remote = new FakeRemote()
    remote.autoReady = false
    remote.lists.set('label', [label('a', 1)])
    const gate = Promise.withResolvers<undefined>()
    const query = remote.query
    remote.query = async (request) => {
      await gate.promise
      return query(request)
    }
    const store = createWorkspaceStore(remote, () => 'req-1', { preloadKinds: ['label'] })
    await attach(store)
    applied(remote, 0, batch(0, [], ''))
    await vi.waitFor(() => { expect(remote.queries).toHaveLength(1) })
    await store.dispose()
    gate.resolve(undefined)
    await Promise.resolve()
    expect(remote.generations[0]!.signal.aborted).toBe(true)
    expect(store.all('label')).toEqual([])
    expect(store.getState().link).not.toBe('live')
  })

  it('shows reconnecting between the drop and the replacement', async () => {
    const { remote, store } = await live()
    const links: string[] = []
    store.subscribe(() => { links.push(store.getState().link) })
    remote.generations[0]!.fail(new CarrierDrop('lost'))
    await vi.waitFor(() => { expect(remote.generations).toHaveLength(2) })
    await settled(store)
    expect(links).toContain('reconnecting')
    expect(links).toContain('connecting')
  })

  it('closes the link with the failure when the stream fails for good', async () => {
    const { remote, store } = await live()
    remote.generations[0]!.fail(new Error('terminal'))
    await vi.waitFor(() => { expect(store.getState()).toMatchObject({ link: 'closed', linkError: { code: 'workspace/stream-failed', message: 'terminal' } }) })
  })

  it('ignores a stream failure that surfaces after the member was detached', async () => {
    const { remote, store } = setup()
    let reject: ((error: Error) => void) | undefined
    remote.$stream = (() => ({
      [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>((_resolve, fail) => { reject = fail }) }),
      dispose: () => { reject?.(new Error('late')); return Promise.resolve() },
    }))
    await attach(store)
    await store.attach(undefined)
    expect(store.getState()).toEqual({ link: 'idle', kinds: {} })
  })

  it('reports a failure that is not an Error', async () => {
    const { remote, store } = await live()
    remote.generations[0]!.fail('plain')
    await vi.waitFor(() => { expect(store.getState().linkError).toEqual({ code: 'workspace/stream-failed', message: 'plain' }) })
  })

  it('keeps the Remote error code on a stream failure', async () => {
    const { remote, store } = await live()
    remote.generations[0]!.fail(failure().error)
    await vi.waitFor(() => { expect(store.getState().linkError?.code).toBe('gateway/internal') })
  })

  it('closes the link when background work faults', async () => {
    const { remote, store } = await live()
    remote.getFault = new Error('assembly fault')
    applied(remote, 0, batch(1, [put('n', 4, 'n', false)]))
    await vi.waitFor(() => { expect(store.getState()).toMatchObject({ link: 'closed', linkError: { message: 'assembly fault' } }) })
  })
})

describe('sources', () => {
  it('keeps selection references stable and notifies only when the selection changed', async () => {
    const { remote, store } = await live()
    const kind = store.selectKind('label')
    const one = store.selectEntity('label', 'a')
    const list = store.selectList('label', entity => entity.name !== 'b')
    const kindSeen = vi.fn()
    const oneSeen = vi.fn()
    const listSeen = vi.fn()
    const stops = [kind.subscribe(kindSeen), one.subscribe(oneSeen), list.subscribe(listSeen)]
    const first = list.getSnapshot()
    expect(list.getSnapshot()).toBe(first)
    expect(first.map(entity => entity.id)).toEqual(['a'])
    applied(remote, 0, batch(1, [put('b', 2, 'other')]))
    await vi.waitFor(() => { expect(listSeen).toHaveBeenCalledTimes(1) })
    expect(oneSeen).not.toHaveBeenCalled()
    expect(kindSeen).toHaveBeenCalled()
    expect(one.getSnapshot()?.name).toBe('a')
    applied(remote, 0, batch(2, [put('a', 2, 'renamed')]))
    await vi.waitFor(() => { expect(oneSeen).toHaveBeenCalledTimes(1) })
    expect(one.getSnapshot()?.name).toBe('renamed')
    for (const stop of stops) stop()
    applied(remote, 0, batch(3, [put('q', 1)]))
    await vi.waitFor(() => { expect(store.find('label', 'q')).toBeDefined() })
    expect(oneSeen).toHaveBeenCalledTimes(1)
  })

  it('projects each entity once per revision', async () => {
    const { remote, store } = await live()
    const project = vi.fn((row: LabelEntity) => ({ title: row.name.toUpperCase() }))
    const rows = store.project('label', project)
    const first = rows.getSnapshot()
    expect(first.map(row => row.title)).toEqual(['A', 'B'])
    expect(project).toHaveBeenCalledTimes(2)
    applied(remote, 0, batch(1, [put('a', 2, 'renamed')]))
    await vi.waitFor(() => { expect(store.find('label', 'a')?.rev).toBe(2) })
    const second = rows.getSnapshot()
    expect(second.map(row => row.title)).toEqual(['RENAMED', 'B'])
    expect(second[1]).toBe(first[1])
    expect(project).toHaveBeenCalledTimes(3)
  })

  it('counts published changes and serves the lab accessors', async () => {
    const { store } = await live()
    expect(store.getVersion()).toBeGreaterThan(0)
    expect(store.getSnapshot()).toBe(store.getState())
    const derived = store.select(state => state.link)
    expect(derived.getSnapshot()).toBe('live')
  })
})

describe('act', () => {
  const applied1 = (patches: readonly EntityPatch[], undo = true): ActResult => ({
    ok: true, value: null, id: ActivityId('act-1'), patches,
    ...undo ? { undo: { id: ActivityId('act-1'), label: { key: 'label.created' } } } : {},
  })

  it('returns an applied result after its entities are cached, with an undo handle bound to the Remote', async () => {
    const { remote, store } = await live()
    remote.lists.get('label')!.push(label('n', 2, 'new'))
    remote.act = () => ({ ok: true, value: applied1([put('n', 2, 'n', false), drop('b', 2)]) })
    const result = await store.act('label.create', { name: 'new' })
    expect(result).toMatchObject({ ok: true, id: 'act-1', undo: { id: 'act-1', label: { key: 'label.created' } } })
    expect(names(store)).toEqual(['a@1:a', 'n@2:new'])
    expect(remote.acts).toEqual([{ name: 'label.create', input: { name: 'new' } }])
  })

  it('returns an applied result without an undo when the action offers none', async () => {
    const { remote, store } = await live()
    remote.act = () => ({ ok: true, value: applied1([], false) })
    const result = await store.act('label.create', {})
    expect(result.ok && result.undo).toBeUndefined()
  })

  it('passes force, approval, binding, and refusal results through unchanged', async () => {
    const { remote, store } = await live()
    const bindings = [{ kind: 'run', id: EntityId('r'), why: 'run' }]
    const results: ActResult[] = [
      { ok: false, status: 'pending', reason: { key: 'approval.pending' }, itemId: ApprovalItemId('item-1') },
      { ok: false, status: 'in-use', reason: { key: 'in-use' }, bindings },
      { ok: false, status: 'refused', reason: { key: 'never' } },
      { ok: false, status: 'invalid', reason: { key: 'label.not-found' } },
      { ok: false, status: 'forbidden', reason: { key: 'guest' } },
    ]
    for (const result of results) {
      remote.act = () => ({ ok: true, value: result })
      expect(await store.act('label.delete', { id: 'a' }, { force: true })).toEqual(result)
    }
    expect(remote.acts.every(request => request.force === true)).toBe(true)
  })

  it('reports a call that did not reach a decision as unavailable', async () => {
    const { store } = await live()
    expect(await store.act('label.delete', { id: 'a' })).toMatchObject({
      ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable', params: { code: 'gateway/internal' } },
    })
  })

  it('shows optimistic edits until the call settles and removes them on failure', async () => {
    const { remote, store } = await live()
    const gate = Promise.withResolvers<undefined>()
    remote.act = async () => { await gate.promise; return { ok: true, value: { ok: false, status: 'refused', reason: { key: 'never' } } } }
    const edit = { kind: 'label', id: EntityId('a'), value: entity('a', 1, 'optimistic') } as const
    const call = store.act('label.rename', { id: 'a' }, {
      optimistic: [edit, { kind: 'label', id: EntityId('b'), value: null }, { kind: 'label', id: EntityId('x'), value: entity('x', 1) }],
    })
    await vi.waitFor(() => { expect(store.find('label', 'a')?.name).toBe('optimistic') })
    expect(store.find('label', 'b')).toBeUndefined()
    expect(store.find('label', 'x')?.name).toBe('x')
    gate.resolve(undefined)
    await call
    expect(names(store)).toEqual(['a@1:a', 'b@1:b'])
  })

  it('does not show optimistic edits for a kind that is not loaded', async () => {
    const { remote, store } = setup()
    await attach(store)
    remote.act = () => failure()
    const call = store.act('label.rename', {}, { optimistic: [{ kind: 'label', id: EntityId('a'), value: entity('a', 1) }] })
    expect(store.all('label')).toEqual([])
    await call
  })
})

describe('undo', () => {
  const doneAct = (patches: readonly EntityPatch[]): ActResult => ({
    ok: true, value: null, id: ActivityId('act-1'), patches, undo: { id: ActivityId('act-1'), label: { key: 'label.renamed' } },
  })

  it('reverses through workspace.undo, applies the patches, and answers repeats with the first outcome', async () => {
    const { remote, store } = await live()
    remote.act = () => ({ ok: true, value: doneAct([put('a', 2, 'a', false)]) })
    remote.lists.get('label')![0] = label('a', 2, 'renamed')
    const result = await store.act('label.rename', { id: 'a', name: 'renamed' })
    if (!result.ok) throw new Error('expected an applied result')
    remote.lists.get('label')![0] = label('a', 3, 'a')
    remote.undo = () => ({ ok: true, value: { ok: true, value: null, id: ActivityId('act-2'), patches: [put('a', 3, 'a', false)] } })
    const undone = await result.undo!.undo()
    expect(undone).toMatchObject({ ok: true, id: 'act-2' })
    expect(store.find('label', 'a')?.name).toBe('a')
    expect(await result.undo!.undo()).toBe(undone)
    expect(remote.undos).toEqual([{ activityId: 'act-1', requestId: 'req-1' }])
  })

  it('retries a transport failure with the same request id', async () => {
    const { remote, store } = await live()
    expect(await store.undo(ActivityId('act-9'))).toMatchObject({ ok: false, status: 'unavailable' })
    remote.undo = () => ({ ok: true, value: { ok: false, status: 'refused', reason: { key: 'undo.changed-since' } } })
    expect(await store.undo(ActivityId('act-9'))).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(remote.undos.map(request => request.requestId)).toEqual(['req-1', 'req-1'])
  })
})

describe('read', () => {
  it('returns the entity or null without caching it, or the failure', async () => {
    const { remote, store } = await live()
    remote.lists.set('label', [label('r', 4, 'read me')])
    expect(await store.read('label', 'r')).toMatchObject({ ok: true, value: { id: 'r', rev: 4 } })
    expect(await store.read('label', 'missing')).toEqual({ ok: true, value: null })
    expect(store.find('label', 'r')).toBeUndefined()
    remote.get = () => failure()
    expect(await store.read('label', 'r')).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
  })
})

describe('activity', () => {
  it('returns a page or the failure', async () => {
    const { remote, store } = await live()
    expect(await store.activity({ limit: 5 })).toEqual({ ok: true, value: { items: [], nextCursor: null } })
    remote.activity = () => failure()
    expect(await store.activity({})).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
  })
})

describe('member lease', () => {
  it('clears the cache when the lease ends and reloads requested kinds for the next member', async () => {
    const { remote, store, lease } = await live()
    expect(store.getState().link).toBe('live')
    lease.abort()
    await vi.waitFor(() => { expect(store.getState().link).toBe('idle') })
    expect(store.view('label')).toMatchObject({ status: 'idle', items: [] })
    remote.lists.set('label', [label('m', 1, 'next member')])
    await attach(store)
    await vi.waitFor(() => { expect(names(store)).toEqual(['m@1:next member']) })
    expect(remote.generations).toHaveLength(2)
  })

  it('attaches nothing for a missing or already ended lease', async () => {
    const { remote, store } = setup()
    await store.attach(undefined)
    const ended = new AbortController()
    ended.abort()
    await store.attach(ended.signal)
    expect(remote.generations).toHaveLength(0)
    expect(store.getState().link).toBe('idle')
  })

  it('replaces the previous lease when a new one attaches', async () => {
    const { remote, store } = await live()
    await attach(store)
    await settled(store)
    expect(remote.generations).toHaveLength(2)
    expect(remote.generations[0]!.signal.aborted).toBe(true)
  })

  it('refetches a kind that was requested before it loaded', async () => {
    const { remote, store } = setup()
    await attach(store)
    await store.refetch('label')
    expect(remote.queries.length).toBeGreaterThan(0)
    expect(store.view('label').status).toBe('ready')
    expect((await store.refetch(), store.view('label').status)).toBe('ready')
  })
})

describe('dispose', () => {
  it('stops the stream, cancels calls, and refuses later ones', async () => {
    const { remote, store } = await live()
    await store.dispose()
    expect(store.getState().link).toBe('closed')
    expect(remote.generations[0]!.signal.aborted).toBe(true)
    expect(await store.act('label.create', {})).toMatchObject({ ok: false, status: 'unavailable', error: { code: 'workspace/store-closed' } })
    expect(await store.undo(ActivityId('x'))).toMatchObject({ ok: false, status: 'unavailable' })
    await store.attach(new AbortController().signal)
    expect(remote.generations).toHaveLength(1)
    await store.dispose()
  })
})

describe('agent avatar look sync', () => {
  const person = (id: string, rev: number, kind: 'human' | 'agent', avatar?: string): WorkspaceEntity => ({
    id: EntityId(id),
    rev,
    name: id,
    kind,
    ...(avatar === undefined ? {} : { avatar }),
  })

  it('syncs loaded agent avatars, updates on patches, and clears on drop or Space switch', async () => {
    const spy = vi.spyOn(kit, 'syncAgentLooks')
    try {
      const remote = new FakeRemote()
      remote.lists.set('person', [
        person('a-atlas', 1, 'agent', 'orb:#2563eb'),
        person('a-plain', 1, 'agent'),
        person('u-maya', 1, 'human', 'ignored'),
      ])
      const store = createWorkspaceStore(remote, () => 'req-1', { preloadKinds: ['person'] })
      stores.push(store)

      const firstLease = await attach(store)
      await settled(store)
      expect(spy).toHaveBeenCalledWith([
        { id: 'a-atlas', avatar: 'orb:#2563eb' },
        { id: 'a-plain', avatar: undefined },
      ])

      spy.mockClear()
      applied(remote, 0, batch(1, [
        { kind: 'person', id: EntityId('a-atlas'), rev: 2, op: 'put', value: person('a-atlas', 2, 'agent', 'spark:#16a34a') },
      ]))
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledWith([
          { id: 'a-atlas', avatar: 'spark:#16a34a' },
          { id: 'a-plain', avatar: undefined },
        ])
      })

      spy.mockClear()
      applied(remote, 0, batch(2, [
        { kind: 'person', id: EntityId('a-atlas'), rev: 3, op: 'drop' },
      ]))
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledWith([
          { id: 'a-plain', avatar: undefined },
          { id: 'a-atlas', avatar: undefined },
        ])
      })

      // Space switch: repopulate space A agent, then attach new Space B lease and verify A is cleared and B synced.
      applied(remote, 0, batch(3, [
        { kind: 'person', id: EntityId('a-space-a'), rev: 1, op: 'put', value: person('a-space-a', 1, 'agent', 'hex:#ea580c') },
      ]))
      await vi.waitFor(() => { expect(spy).toHaveBeenCalledWith(expect.arrayContaining([{ id: 'a-space-a', avatar: 'hex:#ea580c' }])) })

      spy.mockClear()
      remote.lists.set('person', [person('a-space-b', 1, 'agent', 'cube:#7c3aed')])
      firstLease.abort()
      await attach(store)
      await settled(store)
      expect(spy).toHaveBeenCalledWith([{ id: 'a-space-a', avatar: undefined }])
      expect(spy).toHaveBeenCalledWith([{ id: 'a-space-b', avatar: 'cube:#7c3aed' }])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('a member whose change stream the Host refuses', () => {
  it('loads the requested kinds with single calls and reports the store as live', async () => {
    const { remote, store } = setup()
    remote.autoReady = false
    await store.load('label')
    await attach(store)
    await vi.waitFor(() => { expect(remote.generations).toHaveLength(1) })
    remote.generations[0]!.fail(Object.assign(new Error('member peer required'), { code: 'workspace/unauthenticated' }))
    await settled(store)
    expect(names(store)).toEqual(['a@1:a', 'b@1:b'])
    expect(store.getState().linkError).toBeUndefined()
  })
})

describe('a held cache', () => {
  const person = (id: string, self: boolean): WorkspaceEntity => ({ id, rev: 1, kind: 'human', name: id, status: 'active', ...self ? { self: true } : {} }) as never

  /** A live store with labels loaded, held after its lease ended. */
  async function held(persons: readonly WorkspaceEntity[] | undefined): Promise<{ remote: FakeRemote; store: WorkspaceStore }> {
    const { remote, store } = setup()
    remote.pageSize = 1
    if (persons !== undefined) {
      remote.lists.set('person', [...persons])
      await store.load('person')
    }
    await store.load('label')
    const lease = await attach(store)
    await settled(store)
    const holding = store.hold()
    lease.abort()
    await holding
    remote.autoReady = false
    return { remote, store }
  }

  it('refuses an undo and keeps entities for the same member on a later page', async () => {
    const { remote, store } = await held([person('other', false), person('me', true)])
    expect(await store.undo(ActivityId('act-1'))).toMatchObject({ ok: false, status: 'unavailable' })
    expect(remote.undos).toEqual([])
    await attach(store)
    expect(names(store)).toEqual(['a@1:a', 'b@1:b'])
  })

  it('drops entities when the member cannot be confirmed', async () => {
    const unknown = await held(undefined)
    await attach(unknown.store)
    expect(names(unknown.store)).toEqual([])
    const unread = await held([person('me', true)])
    unread.remote.query = () => failure()
    await attach(unread.store)
    expect(names(unread.store)).toEqual([])
  })

  it('has nothing to hold once disposed', async () => {
    const { store } = await live()
    await store.dispose()
    await store.hold()
    expect(store.getState().link).toBe('closed')
  })

  it('stays detached when the lease ends while the single calls load', async () => {
    const { remote, store } = setup()
    remote.autoReady = false
    await store.load('label')
    await attach(store)
    await vi.waitFor(() => { expect(remote.generations).toHaveLength(1) })
    let answer = (): void => {}
    remote.query = request => new Promise((resolve) => {
      answer = () => { resolve({ ok: true, value: { items: remote.lists.get(request.kind) ?? [], nextCursor: null } }) }
    })
    const asked = remote.queries.length
    remote.generations[0]!.fail(Object.assign(new Error('member peer required'), { code: 'workspace/unauthenticated' }))
    await vi.waitFor(() => { expect(remote.queries.length).toBeGreaterThan(asked) })
    await store.attach(undefined)
    answer()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(store.getState().link).toBe('idle')
  })
})
