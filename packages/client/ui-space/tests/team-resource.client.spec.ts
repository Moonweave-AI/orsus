/** Teams resources read actual SQLite state with bounded pages and owned subscriptions. */
import { expect, it } from 'vitest'
import { SpaceScreenStore } from '../src/client/store.ts'
import { teamAddress, teamResourceProvider, teamResourceDenied } from '../src/client/team-resource.ts'
import { ResourceRegistry } from '../../resources/src/client/resources.ts'
import { api } from './space-api.ts'

it('revokes retained reference history when the target is no longer readable', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Reference history access')
    await host.space.setMember(space.id, 'reader', 'member')
    const source = await host.space.createPage({ spaceId: space.id, title: 'Source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    const target = await host.space.createPage({ spaceId: space.id, title: 'Target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await host.space.writeReferences({ fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'cite', mode: 'retain',
      references: [{ toPageId: target.page.id, toSpaceId: space.id, pin: target.revision.id, anchor: null }] })
    const registry = new ResourceRegistry(host.ctx)
    const unregister = registry.register(teamResourceProvider(teamRemote(host), listener => host.ctx.on('space/changed', listener), () => 'reader'))
    const resource = registry.source(teamAddress(space.id, 'reader', 'reference-sources', { pageId: target.page.id }))
    const stop = resource.subscribe(() => {})
    try {
      await expect.poll(() => resource.getSnapshot().status).toBe('live')
      expect(resource.getSnapshot().value).toMatchObject({ kind: 'reference-sources', value: [{ fromPageId: source.page.id }] })
      await host.space.updatePage(target.page.id, { aclMode: 'restrict' })
      await expect.poll(() => resource.getSnapshot().status).toBe('failed')
      expect(teamResourceDenied(resource.getSnapshot())).toBe(true)
    } finally { stop(); unregister() }
  } finally { await host.dispose() }
})

it('reads five real tasks and activities per cursor, refreshes after a commit, and ends on release', async () => {
  const host = await api({ teamPageLimit: 5 })
  const abort = new AbortController()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Resource team')
    const spaceId = store.getSnapshot().spaceId!
    for (let index = 0; index < 7; index++) {
      const created = await host.space.createPage({ spaceId, title: `Actual task ${index}`, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
      await host.space.recordTeamActivity(spaceId, 'owner', 'team-task-created', created.page.id, created.page.title)
    }
    await store.refresh()
    const remote = teamRemote(host)
    const provider = teamResourceProvider(remote, listener => store.subscribe(listener), () => store.getSnapshot().actorId ?? 'owner')
    const stream = provider.open(teamAddress(spaceId, 'owner', 'tasks', { group: 'notStarted' }), { signal: abort.signal })[Symbol.asyncIterator]()
    const first = await stream.next()
    if (first.done || !first.value.ok || first.value.value.kind !== 'tasks') throw new Error('Expected a real task page')
    expect(first.value.value.value.items).toHaveLength(5)
    expect(first.value.value.value.total).toBe(7)
    const cursor = first.value.value.value.nextCursor!
    const nextAbort = new AbortController()
    const next = provider.open(teamAddress(spaceId, 'owner', 'tasks', { group: 'notStarted', cursor }), { signal: nextAbort.signal })[Symbol.asyncIterator]()
    const second = await next.next()
    if (second.done || !second.value.ok || second.value.value.kind !== 'tasks') throw new Error('Expected the remaining real task page')
    expect(second.value.value.value.items).toHaveLength(2)
    expect(new Set([...first.value.value.value.items, ...second.value.value.value.items].map(task => task.id)).size).toBe(7)
    const exact = await remote.task({ spaceId, actorId: 'owner', pageId: second.value.value.value.items[0]!.id })
    expect(exact).toMatchObject({ ok: true, value: { task: { id: second.value.value.value.items[0]!.id, human: false } } })
    nextAbort.abort(); await next.return?.()
    const registry = new ResourceRegistry(host.ctx)
    const unregister = registry.register(provider)
    const source = registry.source(teamAddress(spaceId, 'owner', 'activity'))
    const stop = source.subscribe(() => {})
    await expect.poll(() => source.getSnapshot().status).toBe('live')
    const activity = await remote.activity({ spaceId, actorId: 'owner' })
    if (!activity.ok) throw new Error(activity.error.message)
    expect(activity.value.items).toHaveLength(5)
    expect(activity.value.nextCursor).not.toBeNull()
    expect(source.getSnapshot().value).toEqual({ kind: 'activity', value: activity.value })
    await host.space.createPage({ spaceId, title: 'Committed later', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    await store.refresh()
    const refreshed = await stream.next()
    if (refreshed.done || !refreshed.value.ok || refreshed.value.value.kind !== 'tasks') throw new Error('Expected committed refresh')
    expect(refreshed.value.value.value.total).toBe(8)
    stop(); unregister()
    abort.abort()
    expect(await stream.next()).toMatchObject({ done: true })
  } finally { abort.abort(); await host.dispose() }
})

function teamRemote(host: Awaited<ReturnType<typeof api>>): Parameters<typeof teamResourceProvider>[0] {
  return {
    overview: async request => ({ ok: true, value: host.ctx.teamController.overview(request) }),
    tasks: async request => ({ ok: true, value: host.ctx.teamController.tasks(request) }),
    task: async request => ({ ok: true, value: host.ctx.teamController.task(request) }),
    history: async request => ({ ok: true, value: host.ctx.teamController.history(request) }),
    activity: async request => ({ ok: true, value: host.ctx.teamController.activity(request) }),
    taskOutputHistory: async request => ({ ok: true, value: host.ctx.spaceController.taskOutputHistory(request) }),
    taskRunMetrics: async (request, signal) => ({
      ok: true, value: await host.ctx.spaceController.taskRunMetrics(request, signal ?? new AbortController().signal),
    }),
    verificationTargets: async request => ({ ok: true, value: host.ctx.spaceController.verificationTargets(request) }),
    verificationHistory: async request => ({ ok: true, value: host.ctx.spaceController.verificationHistory(request) }),
    referenceSources: async request => ({ ok: true, value: host.ctx.spaceController.referenceSources(request) }),
    nativeReviewState: async (request: Parameters<typeof host.ctx.spaceController.nativeReviewState>[0]) => ({
      ok: true, value: host.ctx.spaceController.nativeReviewState(request),
    }),
    nativeProjectState: async (request: Parameters<typeof host.ctx.spaceController.nativeProjectState>[0]) => ({
      ok: true, value: host.ctx.spaceController.nativeProjectState(request),
    }),
  }
}

it('hides retained Teams content after the real member access check rejects a revoked reader', async () => {
  const host = await api()
  let stop = () => {}
  let unregister = () => {}
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Private team')
    const spaceId = store.getSnapshot().spaceId!
    const person = await host.space.inviteMember(spaceId, 'owner', 'Reader', 'member', 'isolated-password')
    await store.login('Reader', 'isolated-password')
    const registry = new ResourceRegistry(host.ctx)
    unregister = registry.register(teamResourceProvider(teamRemote(host), listener => store.subscribe(listener),
      () => store.getSnapshot().actorId ?? 'owner'))
    const source = registry.source(teamAddress(spaceId, person.principalId, 'overview'))
    stop = source.subscribe(() => {})
    await expect.poll(() => source.getSnapshot().status).toBe('live')
    const authorized = source.getSnapshot().value
    expect(teamResourceDenied(source.getSnapshot())).toBe(false)
    await host.space.removeMember(spaceId, 'owner', person.principalId)
    await store.refresh()
    await expect.poll(() => source.getSnapshot().status).toBe('failed')
    expect(source.getSnapshot().failure?.code).toBe('teams/forbidden')
    expect(source.getSnapshot().value).toEqual(authorized)
    expect(teamResourceDenied(source.getSnapshot())).toBe(true)
  } finally { stop(); unregister(); await host.dispose() }
})
