// @vitest-environment jsdom
/** Agent partial writes against the real SQLite ledger, with explicit admission barriers. */
import { expect, it } from 'vitest'
import { api } from './space-api.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'

function barrier() {
  let finish = (): void => undefined
  const promise = new Promise<void>((resolve) => { finish = resolve })
  return { promise, release: finish }
}

it('merges queued field edits into acknowledged settings while the preceding rename is in flight', async () => {
  const host = await api()
  const entered = barrier()
  const release = barrier()
  const requests: Parameters<SpaceApi['upsertAgent']>[0][] = []
  const pending: Promise<boolean>[] = []
  const store = new SpaceScreenStore({ ...host.api, upsertAgent: async (request) => {
    if (request.agentId !== undefined) {
      requests.push(request)
      if (requests.length === 1) { entered.release(); await release.promise }
    }
    return host.api.upsertAgent(request)
  } })
  try {
    await store.createSpace('Partial agent writes')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: 'Retain evidence.',
      modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    pending.push(store.saveAgent({ agentId: member.id, name: 'Research lead', expectedName: member.name, duty: 'Initial edit' }))
    await entered.promise
    pending.push(store.saveAgent({ agentId: member.id, duty: 'Final duty', readableScope: 'selected' }))
    pending.push(store.saveAgent({ agentId: member.id, instructions: 'Retain measured evidence.', writableScope: 'selected',
      avatar: { kind: 'emoji', value: '🔬' } }))
    expect(requests).toHaveLength(1)
    release.release()
    expect(await Promise.all(pending)).toEqual([true, true, true])
    expect(requests.map(request => request.name)).toEqual(['Research lead', 'Research lead', 'Research lead'])
    expect(host.space.getAgent(member.id)).toMatchObject({ name: 'Research lead', duty: 'Final duty',
      instructions: 'Retain measured evidence.', readableScope: 'selected', writableScope: 'selected',
      avatar: { kind: 'emoji', value: '🔬' }, modelId: 'provider/model' })
  } finally {
    release.release()
    await Promise.allSettled(pending)
    await host.dispose()
  }
})

it('rejects an externally stale rename and retains the remote name when a later partial edit is retried', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('External agent rename')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: 'Retain evidence.',
      modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    await host.space.updatePage(member.pageId, { title: 'Directory rename' })
    expect(await store.saveAgent({ agentId: member.id, name: 'Stale local rename', expectedName: member.name })).toBe(false)
    expect(host.space.getAgent(member.id)?.name).toBe('Directory rename')
    expect(store.getSnapshot().error).not.toBeNull()
    await store.refresh()
    expect(await store.saveAgent({ agentId: member.id, duty: 'Reviewed duty' })).toBe(true)
    expect(host.space.getAgent(member.id)).toMatchObject({ name: 'Directory rename', duty: 'Reviewed duty',
      instructions: 'Retain evidence.' })
  } finally { await host.dispose() }
})

it('rechecks queued agent writes after the current member loses page permission', async () => {
  const host = await api()
  const entered = barrier()
  const release = barrier()
  const pending: Promise<boolean>[] = []
  let updates = 0
  const store = new SpaceScreenStore({ ...host.api, upsertAgent: async (request) => {
    const result = await host.api.upsertAgent(request)
    if (request.agentId !== undefined && ++updates === 1) { entered.release(); await release.promise }
    return result
  } })
  try {
    await store.createSpace('Queued settings authority')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: 'Retain evidence.',
      modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    const person = await host.space.inviteMember(member.spaceId, null, 'Editor', 'member', 'secret')
    const share = { pageId: member.pageId, actorId: 'owner', granteePrincipalId: person.principalId,
      actions: ['read' as const, 'write' as const], expiresAt: null, previewId: null }
    const previewId = await host.space.share(share)
    if (previewId !== null) await host.space.share({ ...share, previewId })
    await store.login('Editor', 'secret')
    pending.push(store.saveAgent({ agentId: member.id, duty: 'Authorized duty' }))
    await entered.promise
    pending.push(store.saveAgent({ agentId: member.id, instructions: 'Must remain unsaved after revocation.' }))
    await host.space.revoke(member.pageId, person.principalId)
    release.release()
    expect(await Promise.all(pending)).toEqual([true, false])
    expect(host.space.getAgent(member.id)).toMatchObject({ duty: 'Authorized duty', instructions: 'Retain evidence.' })
    expect(store.getSnapshot().error).not.toBeNull()
  } finally {
    release.release()
    await Promise.allSettled(pending)
    await host.dispose()
  }
})

it('advances the conditional name through queued local renames without overwriting an external rename', async () => {
  const host = await api()
  const entered = barrier()
  const release = barrier()
  const pending: Promise<boolean>[] = []
  let updates = 0
  const store = new SpaceScreenStore({ ...host.api, upsertAgent: async (request) => {
    const result = await host.api.upsertAgent(request)
    if (request.agentId !== undefined && ++updates === 1) { entered.release(); await release.promise }
    return result
  } })
  try {
    await store.createSpace('Local rename sequence')
    await store.saveAgent({ name: 'Researcher', duty: '', instructions: 'Retain evidence.', modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    pending.push(store.saveAgent({ agentId: member.id, name: 'Research lead', expectedName: member.name }))
    await entered.promise
    pending.push(store.saveAgent({ agentId: member.id, name: 'Research director', expectedName: member.name }))
    release.release()
    expect(await Promise.all(pending)).toEqual([true, true])
    expect(host.space.getAgent(member.id)?.name).toBe('Research director')
    await host.space.updatePage(member.pageId, { title: 'External name' })
    expect(await store.saveAgent({ agentId: member.id, name: 'Stale overwrite', expectedName: 'Research director' })).toBe(false)
    expect(host.space.getAgent(member.id)?.name).toBe('External name')
  } finally {
    release.release()
    await Promise.allSettled(pending)
    await host.dispose()
  }
})

it('refuses a deferred editor scope after identity changes rather than rebinding it to the owner', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Captured editor identity')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    const person = await host.space.inviteMember(member.spaceId, null, 'Editor', 'admin', 'secret')
    await store.login('Editor', 'secret')
    const scope = { spaceId: member.spaceId, actorId: person.principalId }
    store.signOut()
    await store.refresh()
    expect(await store.saveAgent({ agentId: member.id, duty: 'Old actor queued duty' }, scope)).toBe(false)
    expect(host.space.getAgent(member.id)?.duty).toBe('Original duty')
  } finally { await host.dispose() }
})

it('retains actor-scoped drafts through login and keeps newer text when an earlier value is acknowledged', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Retained member drafts')
    await store.saveAgent({ name: 'Researcher', duty: 'Original duty', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = store.getSnapshot().snapshot!.agents[0]!
    const person = await host.space.inviteMember(member.spaceId, null, 'Editor', 'admin', 'secret')
    const key = JSON.stringify([member.spaceId, 'owner', member.id])
    store.editMemberDraft(key, { name: 'First local name', duty: 'Unsaved duty' }, { name: member.name, duty: member.duty })
    store.beginMemberDraft(key)
    store.editMemberDraft(key, { name: 'Newer local name' }, { name: member.name, duty: member.duty })
    await store.login('Editor', 'secret')
    expect(store.getSnapshot().memberDrafts[key]?.changes).toEqual({ name: 'Newer local name', duty: 'Unsaved duty' })
    expect(store.getSnapshot().memberDrafts[JSON.stringify([member.spaceId, person.principalId, member.id])]).toBeUndefined()
    store.finishMemberDraft(key, { name: 'First local name' }, null)
    expect(store.getSnapshot().memberDrafts[key]).toMatchObject({ pending: 0, expectedName: 'First local name',
      changes: { name: 'Newer local name', duty: 'Unsaved duty' } })
    store.beginMemberDraft(key)
    store.finishMemberDraft(key, { duty: 'Unsaved duty' }, 'Write permission was withdrawn')
    store.signOut()
    await store.refresh()
    expect(store.getSnapshot().memberDrafts[key]).toMatchObject({ pending: 0, error: 'Write permission was withdrawn',
      changes: { name: 'Newer local name', duty: 'Unsaved duty' } })
  } finally { await host.dispose() }
})
