// @vitest-environment jsdom
/** Real SQLite session bindings drive sidebar paths and permission changes. */
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { SessionId } from '@moonweaveai/orsus-session'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SessionHierarchyRegistry } from '@moonweaveai/orsus-client-ui-workspace/src/client/session-hierarchy.ts'
import { api } from './space-api.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import { spaceSessionHierarchy } from '../src/client/session-hierarchy.ts'
import { en } from '../src/client/locales.ts'

it('groups persisted agent topics by project and page, following renames and moves', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Research')
    await host.space.attachMount(space.id, 'directory-workspace', 'Measurements project', null)
    const folder = await host.space.createPage({ spaceId: space.id, title: 'Research notes', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const page = await host.space.createPage({ spaceId: space.id, parentId: folder.page.id, title: 'Evidence', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const destination = await host.space.createPage({ spaceId: space.id, title: 'Revised notes', kind: 'content',
      bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Research partner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'emoji', value: '🔬' } })
    const scope = { spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      readablePageIds: [page.page.id], writablePageIds: [], searchRootIds: [page.page.id], includeChildren: false,
      followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null, purpose: 'conversation' as const }
    await host.space.bindWorkSet({ ...scope, sessionId: 'first-topic' })
    await host.space.bindWorkSet({ ...scope, sessionId: 'second-topic' })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    const projection = () => spaceSessionHierarchy(store.getSnapshot(), [], key => en[key])
    const source = createSnapshotStore(projection())
    const stop = store.subscribe(() => { source.set(projection()) })
    const registry = new SessionHierarchyRegistry()
    const unregister = registry.register('space', source, () => { void store.refresh() })
    const paths = () => [...registry.getSnapshot().paths.values()].map(path => path.map(group => group.label))
    expect(paths()).toEqual(Array.from({ length: 2 }, () =>
      ['Research', 'Measurements project', 'Research notes', 'Evidence', 'Research partner']))
    expect(registry.getSnapshot().paths.get(SessionId('first-topic'))?.at(-1))
      .toMatchObject({ kind: 'agent', avatar: { kind: 'emoji', text: '🔬' } })
    await host.space.updatePage(agent.pageId, { title: 'Updated partner' })
    await store.refresh()
    expect(paths().map(path => path.at(-1))).toEqual(['Updated partner', 'Updated partner'])
    await host.space.movePage(page.page.id, destination.page.id, null, 'owner')
    await store.refresh()
    expect(paths()).toEqual(Array.from({ length: 2 }, () =>
      ['Research', 'Measurements project', 'Revised notes', 'Evidence', 'Updated partner']))
    stop(); unregister()
    expect(registry.getSnapshot().paths.size).toBe(0)
  } finally { await host.dispose() }
})

it('keeps revoked managed topics hidden instead of returning them to the ordinary session list', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Private team')
    const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'guest', 'reader-password')
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Private partner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const grant = { pageId: agent.pageId, granteePrincipalId: member.principalId, actions: ['read'] as const,
      expiresAt: null, actorId: 'owner' }
    const previewId = await host.space.share({ ...grant, previewId: null })
    if (previewId !== null) await host.space.share({ ...grant, previewId })
    await host.space.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: member.principalId,
      sessionId: 'private-topic', runId: null, readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null, purpose: 'conversation' })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.login('Reader', 'reader-password')
    expect(store.getSnapshot().bindings.map(binding => binding.sessionId)).toContain('private-topic')
    await host.space.revoke(agent.pageId, member.principalId)
    await store.refresh()
    const projection = spaceSessionHierarchy(store.getSnapshot(), [], key => en[key])
    const source = createSnapshotStore(projection), registry = new SessionHierarchyRegistry()
    const unregister = registry.register('space', source, () => { void store.refresh() })
    expect(registry.getSnapshot().paths.has(SessionId('private-topic'))).toBe(false)
    expect(registry.getSnapshot().hidden.has(SessionId('private-topic'))).toBe(true)
    expect(registry.getSnapshot().hidden.has(SessionId('ordinary-topic'))).toBe(false)
    unregister()
  } finally { await host.dispose() }
})

it('fails closed after a real bindings transport interruption and retries without discarding managed identities', async () => {
  const host = await api()
  let disconnected = true
  const server = createServer((request, response) => {
    if (disconnected) { request.socket.destroy(); return }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Parameters<SpaceApi['bindings']>[0]
      void host.api.bindings(payload).then((result) => {
        response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(result))
      }, (error: unknown) => { response.destroy(error instanceof Error ? error : new Error(String(error))) })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', () => { resolve() })
  })
  try {
    const space = await host.space.createSpace('Connected team')
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Writer', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    await host.space.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', sessionId: 'bound-topic',
      runId: null, readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false,
      followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null, purpose: 'conversation' })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Bindings transport did not bind TCP')
    const store = new SpaceScreenStore({ ...host.api, bindings: async (request) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/bindings`, { method: 'POST', body: JSON.stringify(request) })
      return await response.json() as Awaited<ReturnType<SpaceApi['bindings']>>
    } })
    const projection = () => spaceSessionHierarchy(store.getSnapshot(), [], key => en[key])
    const source = createSnapshotStore(projection()), registry = new SessionHierarchyRegistry()
    const stop = store.subscribe(() => { source.set(projection()) })
    const unregister = registry.register('space', source, () => { void store.refresh() })
    expect(registry.getSnapshot().pending).toBe(true)
    await store.refresh()
    expect(registry.getSnapshot().pending).toBe(false)
    expect(registry.getSnapshot().error).toBeTruthy()
    expect(registry.getSnapshot().paths.size).toBe(0)
    disconnected = false
    registry.retry()
    await waitFor(() => { expect(registry.getSnapshot().paths.has(SessionId('bound-topic'))).toBe(true) })
    disconnected = true
    await store.refresh()
    expect(registry.getSnapshot().paths.size).toBe(0)
    expect(registry.getSnapshot().hidden.has(SessionId('bound-topic'))).toBe(true)
    expect(registry.getSnapshot().error).toBeTruthy()
    disconnected = false
    registry.retry()
    await waitFor(() => { expect(registry.getSnapshot().error).toBeNull() })
    expect(registry.getSnapshot().paths.has(SessionId('bound-topic'))).toBe(true)
    stop(); unregister()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => { if (error === undefined) resolve(); else reject(error) })
    })
    await host.dispose()
  }
})
