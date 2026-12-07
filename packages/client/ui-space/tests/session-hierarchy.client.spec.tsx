// @vitest-environment jsdom
/** Real SQLite session bindings drive collapsible sidebar paths and permission changes. */
import { createServer } from 'node:http'
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SessionId } from '@moonweaveai/cantilune-session'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { en as commonEn } from '@moonweaveai/cantilune-client-locale/src/locales/en.ts'
import { en as workspaceEn } from '@moonweaveai/cantilune-client-ui-workspace/src/client/locales.ts'
import { SessionHierarchyRegistry } from '@moonweaveai/cantilune-client-ui-workspace/src/client/session-hierarchy.ts'
import { SessionHierarchy } from '@moonweaveai/cantilune-client-ui-workspace/src/client/rows/SessionHierarchy.tsx'
import { api } from './space-api.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import { spaceSessionHierarchy } from '../src/client/session-hierarchy.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('groups persisted agent topics by project and page, retaining explicit collapse through refresh and rename', async () => {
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
    let opened: string | null = null
    function Tree() {
      const value = useSyncExternalStore(registry.subscribe, registry.getSnapshot)
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      return <SessionHierarchy hierarchy={value} rows={state.bindings.map(binding => ({ id: SessionId(binding.sessionId),
        title: binding.sessionId, blank: false, running: false, runningSubagentCount: 0, completed: false,
        pinned: false, archived: false, updatedAt: 0 }))} currentId={SessionId('first-topic')} revealSessionId={undefined}
      onSessionRevealed={() => { throw new Error('No search reveal requested') }} open={(id) => { opened = id }}
      requestSessionRename={() => { throw new Error('No session rename requested') }} renderSlot={() => null}
      t={makeTranslate(workspaceEn, commonEn)} />
    }
    render(<Tree />)
    const workspace = screen.getByRole('group', { name: 'Research' })
    const project = within(workspace).getByRole('group', { name: 'Measurements project' })
    const parent = within(project).getByRole('group', { name: 'Research notes' })
    const document = within(parent).getByRole('group', { name: 'Evidence' })
    const agentGroup = within(document).getByRole('group', { name: 'Research partner' })
    expect(within(agentGroup).getAllByRole('treeitem')).toHaveLength(2)
    expect(within(agentGroup).getByText('🔬')).toBeTruthy()
    fireEvent.click(within(agentGroup).getByRole('treeitem', { name: /second-topic/ }))
    expect(opened).toBe('second-topic')
    fireEvent.click(within(agentGroup).getByRole('button', { name: /Research partner/ }))
    await act(async () => { await store.refresh() })
    expect(screen.queryAllByRole('treeitem')).toHaveLength(0)
    await act(async () => {
      await host.space.updatePage(agent.pageId, { title: 'Updated partner' })
      await store.refresh()
    })
    expect(screen.getByRole('button', { name: /Updated partner/ }).getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      await host.space.movePage(page.page.id, destination.page.id, null, 'owner')
      await store.refresh()
    })
    expect(screen.queryByRole('group', { name: 'Research notes' })).toBeNull()
    expect(within(screen.getByRole('group', { name: 'Revised notes' })).getAllByRole('treeitem')).toHaveLength(2)
    expect(registry.getSnapshot().paths.size).toBe(2)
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
