/** Space navigation uses its live snapshot; immutable avatar blobs are fetched once per active reader. */
import { RemoteError } from '@moonweaveai/orsus-client-test-runtime'
import { expect, it, vi } from 'vitest'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

it('loads portraits concurrently, prunes unused images, and clears reuse when the reader changes', async () => {
  const host = await api()
  const release = Promise.withResolvers<undefined>()
  let refresh: Promise<void> | undefined
  try {
    const space = await host.space.createSpace('Portrait loading')
    const ids: string[] = []
    for (let index = 0; index < 12; index += 1) {
      const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><text>${index}</text></svg>`).toString('base64')
      const blobId = await host.space.putBlob('image/svg+xml', data)
      ids.push(blobId)
      await host.space.upsertAgent({ spaceId: space.id, name: `Agent ${index}`, duty: '', instructions: '',
        modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'image', blobId } })
    }
    const read = host.api.blob
    const requested: string[] = []
    const store = new SpaceScreenStore({ ...host.api, blob: async (request) => {
      requested.push(request.blobId)
      await release.promise
      return read(request)
    } })
    refresh = store.refresh()
    await vi.waitFor(() => { expect(requested).toHaveLength(12) })
    release.resolve(undefined)
    await refresh
    expect(Object.keys(store.getSnapshot().avatars).sort()).toEqual(ids.sort())
    await store.refresh()
    expect(requested).toHaveLength(12)
    const first = store.getSnapshot().snapshot!.agents.find(agent => agent.name === 'Agent 0')!
    expect(await store.saveAgent({ agentId: first.id, avatar: { kind: 'monogram' } })).toBe(true)
    expect(Object.keys(store.getSnapshot().avatars)).toHaveLength(11)
    expect(requested).toHaveLength(12)
    await host.space.inviteMember(space.id, null, 'Portrait reader', 'admin', 'fixture-password')
    expect(await store.login('Portrait reader', 'fixture-password')).toBe(true)
    expect(requested).toHaveLength(23)
  } finally {
    release.resolve(undefined)
    await refresh
    await host.dispose()
  }
})

it.each([['sign-in', true], ['sign-in', false], ['invitation', true], ['invitation', false]] as const)(
  'holds a %s submitted before the first Space list until the list has loaded (%s)', async (kind, listed) => {
    const host = await api()
    const release = Promise.withResolvers<undefined>()
    const pending: Promise<unknown>[] = []
    try {
      const space = await host.space.createSpace('Early sign-in')
      await host.space.inviteMember(space.id, null, 'Early reader', 'member', 'fixture-password')
      const login = vi.fn(host.api.login)
      const verifyInvitation = vi.fn((_request: Parameters<typeof host.api.verifyInvitation>[0]) =>
        Promise.resolve({ ok: true as const, value: { verified: true as const } }))
      const store = new SpaceScreenStore({ ...host.api, login, verifyInvitation, listSpaces: async (request) => {
        await release.promise
        return listed ? host.api.listSpaces(request) : { ok: false as const, error: new RemoteError('gateway/internal', 'The Space list is unavailable.', {}) }
      } })
      const loading = store.refresh()
      const submitted = kind === 'sign-in' ? store.login('Early reader', 'fixture-password')
        : store.verifyInvitation('early@example.test', 'fixture-password')
      pending.push(loading, submitted)
      expect(login).not.toHaveBeenCalled()
      expect(verifyInvitation).not.toHaveBeenCalled()
      release.resolve(undefined)
      expect(await submitted).toBe(listed)
      await loading
      expect((kind === 'sign-in' ? login : verifyInvitation).mock.calls.map(([request]) => request.spaceId)).toEqual(listed ? [space.id] : [])
      if (!listed) expect(store.getSnapshot().error).toBe('The Space list is unavailable.')
    } finally { release.resolve(undefined); await Promise.allSettled(pending); await host.dispose() }
  })

it('switches Home and Tasks from the live snapshot without restarting its remote refresh', async () => {
  const host = await api()
  const pending: Promise<void>[] = []
  try {
    await host.space.createSpace('Instant destinations')
    const list = vi.fn(host.api.listSpaces)
    const store = new SpaceScreenStore({ ...host.api, listSpaces: list })
    const reload = store.refresh.bind(store)
    vi.spyOn(store, 'refresh').mockImplementation(() => { const work = reload(); pending.push(work); return work })
    await store.refresh()
    list.mockClear()
    const snapshot = store.getSnapshot().snapshot
    store.navigate('home')
    expect(store.getSnapshot().surface).toBe('home')
    store.navigate('tasks')
    expect(store.getSnapshot().surface).toBe('tasks')
    expect(store.getSnapshot().snapshot).toBe(snapshot)
    expect(list).not.toHaveBeenCalled()
  } finally { await Promise.allSettled(pending); await host.dispose() }
})
