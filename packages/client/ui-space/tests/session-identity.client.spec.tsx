// @vitest-environment jsdom
/** Persisted session identities and actor-scoped drafts through real SQLite and mounted files. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SessionId } from '@moonweaveai/orsus-session'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { HoverCardGroup } from '@moonweaveai/orsus-client-ui-primitives'
import type { ChatNode } from '@moonweaveai/orsus-client-ui-chat/client'
import { ChatSnapshotBuilder } from '@moonweaveai/orsus-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { zh as workspaceZh } from '@moonweaveai/orsus-client-ui-workspace/src/client/locales.ts'
import { SessionNodeItem } from '@moonweaveai/orsus-client-ui-workspace/src/client/rows/Rows.tsx'
import { api } from './space-api.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceTranslate } from '../src/client/SpacePage.tsx'
import { SidebarAgentIdentity, TurnIdentity } from '../src/client/SpaceConversationIdentity.tsx'
import { SpaceAgentWorkspace } from '../src/client/SpaceAgentWorkspace.tsx'
import { zh } from '../src/client/locales.ts'
import { rowControls } from '../../ui-workspace/tests/row-controls.ts'

afterEach(cleanup)
const t: SpaceTranslate = key => zh[key]

it('shows one identity per consecutive assigned agent across assistant steps and remounts', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Identity grouping')
    const agents = await Promise.all(['A', 'B'].map(name => host.space.upsertAgent({ spaceId: space.id, name,
      duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false,
      avatar: { kind: 'monogram' } })))
    const sessionId = SessionId('identity-grouping')
    await host.space.bindWorkSet({ spaceId: space.id, aiMemberId: agents[0]!.id, authorizedBy: 'owner', runId: null,
      sessionId, purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    await host.space.stampAssignment(sessionId, agents[0]!.id, 0)
    await host.space.stampAssignment(sessionId, agents[1]!.id, 40)
    await host.space.stampAssignment(sessionId, agents[0]!.id, 60)
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectSpace(space.id)
    const rows = [10, 20, 30, 40, 50, 60]
    const nodes: ChatNode<'assistant-step'>[] = rows.map(seq => ({
      key: `assistant:${seq}`, id: String(seq), target: 'chat', kind: 'assistant-step', anchorSeq: seq,
      location: { kind: 'session' }, visibility: 'visible',
      data: { status: 'settled', time: seq, turn: 1, step: seq, blocks: [{ kind: 'text', text: `Reply ${seq}` }] },
    }))
    const timeline = { turnOrder: [], turns: new Map() }
    const builder = new ChatSnapshotBuilder()
    let chat = builder.replace({ nodes: [], timeline })
    for (const node of nodes) chat = builder.apply({ upserts: [node], timeline })
    function Replies({ mounted = rows }: { mounted?: readonly number[] }) {
      const useSpace: Parameters<typeof TurnIdentity>[0]['useSpace'] = selector => selector(useSyncExternalStore(
        listener => store.subscribe(listener), () => store.getSnapshot()))
      return <>{mounted.map((seq) => {
        const node = chat.nodes.get(`assistant:${seq}`) as ChatNode<'assistant-step'>
        return <div key={seq} data-reply={seq}>
          <TurnIdentity sessionId={sessionId} seq={seq} previousSeq={node.data.previousAssistantSeq} useSpace={useSpace} />
          <span>{`Reply ${seq}`}</span>
        </div>
      })}</>
    }
    const view = render(<Replies />)
    const identities = () => [...view.container.querySelectorAll('[data-reply]')].map(row => ({
      reply: row.getAttribute('data-reply'), identity: row.querySelector('p')?.textContent ?? null,
    }))
    expect(identities()).toEqual([
      { reply: '10', identity: 'A' }, { reply: '20', identity: null }, { reply: '30', identity: null },
      { reply: '40', identity: 'B' }, { reply: '50', identity: null }, { reply: '60', identity: 'A' },
    ])
    await expect(`${JSON.stringify(identities(), null, 2)}\n`).toMatchFileSnapshot('./expected/consecutive-agent-identities.json')
    view.rerender(<Replies mounted={[50, 60]} />)
    expect(identities()).toEqual([{ reply: '50', identity: null }, { reply: '60', identity: 'A' }])
    view.rerender(<Replies />)
    expect(view.container.querySelectorAll('p')).toHaveLength(3)
    chat = new ChatSnapshotBuilder().replace({ nodes, timeline })
    view.rerender(<Replies />)
    expect(view.container.querySelectorAll('p')).toHaveLength(3)
    const other = await host.space.createSpace('Another workspace')
    await act(async () => { await store.selectSpace(other.id) })
    expect(identities()).toEqual([
      { reply: '10', identity: 'A' }, { reply: '20', identity: null }, { reply: '30', identity: null },
      { reply: '40', identity: 'B' }, { reply: '50', identity: null }, { reply: '60', identity: 'A' },
    ])
  } finally { await host.dispose() }
})

it('shows persisted sidebar identities and reports an unavailable conversation catalog without inventing history', async () => {
  const home = await mkdtemp(join(tmpdir(), 'space-identity-home-'))
  vi.stubEnv('ORSUS_HOME', home)
  const host = await api()
  try {
    const space = await host.space.createSpace('Team')
    const other = await host.space.createSpace('Other')
    const avatar = await host.space.putBlob('image/png',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC')
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Research partner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'image', blobId: avatar } })
    const scope = { spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: 'read', maxTokens: null, instruction: null }
    await host.space.bindWorkSet({ ...scope, sessionId: 'manual-topic', purpose: 'conversation' })
    await host.space.bindWorkSet({ ...scope, sessionId: 'discussion-topic', purpose: 'mention' })
    const task = await host.space.createPage({ spaceId: space.id, title: 'Assigned work', kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '' })
    await host.space.transitionTask(task.page.id, 'queued', 'owner')
    const run = await host.space.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id, toolPreset: 'read',
      readablePageIds: [], hold: true, actorId: 'owner' })
    await host.space.attachRunSession(run.run.id, 'task-topic')
    await host.space.activateRun(run.run.id, 0)
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectSpace(other.id)
    let opened: string | null = null
    function Rows() {
      const useSpace: Parameters<typeof SidebarAgentIdentity>[0]['useSpace'] = selector => selector(useSyncExternalStore(
        listener => store.subscribe(listener), () => store.getSnapshot()))
      const state = useSpace(value => value)
      return <HoverCardGroup>{state.bindings.map((binding, index) => <SessionNodeItem key={binding.sessionId}
        node={{ id: SessionId(binding.sessionId), title: binding.sessionId, running: index === 1,
          runningSubagentCount: 0, completed: false, updatedAt: 0, pinned: false, archived: index === 2 }}
        currentId={undefined} now={0} onOpen={(id) => { opened = id }} onRenameRequest={() => { throw new Error('No rename requested') }}
        t={makeTranslate(workspaceZh, commonZh)} renderSlot={(name: string) => name === 'sidebar.session.row.identity'
          ? <SidebarAgentIdentity sessionId={SessionId(binding.sessionId)} useSpace={useSpace} /> : null} />)}</HoverCardGroup>
    }
    const rows = render(<Rows />)
    expect(rowControls()).toHaveLength(3)
    /** Open one row's hover card, check whose portrait it shows, and close it again. */
    const expectIdentity = async (row: HTMLElement, name: string) => {
      expect(screen.queryByLabelText(name)).toBeNull()
      fireEvent.pointerEnter(row)
      const portrait = (await screen.findAllByLabelText(name, undefined, { timeout: 2000 }))[0]!
      expect((portrait.matches('img') ? portrait : portrait.querySelector('img'))?.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
      fireEvent.pointerLeave(row)
      await waitFor(() => { expect(screen.queryByLabelText(name)).toBeNull() })
    }
    for (const row of rowControls()) await expectIdentity(row, agent.name)
    fireEvent.click(screen.getByText('discussion-topic'))
    expect(opened).toBe('discussion-topic')
    fireEvent.click(screen.getByText('task-topic'))
    expect(opened).toBe('task-topic')
    await act(async () => {
      await host.space.updatePage(agent.pageId, { title: 'Renamed partner' })
      fireEvent.focus(window)
      await store.refresh()
    })
    await expectIdentity(rowControls()[0]!, 'Renamed partner')
    rows.unmount()
    await store.selectSpace(space.id)
    function Workspace() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      return <SpaceAgentWorkspace agent={state.snapshot!.agents[0]!} snapshot={state.snapshot!}
        actions={createSpaceActions(store)} bindings={state.bindings} t={t} activity={false}
        onOpenPage={() => { throw new Error('No page navigation requested') }} onOpenSession={(id) => { opened = id }}
        renderSlot={() => null} />
    }
    render(<Workspace />)
    const unavailable = await screen.findByRole('alert')
    expect(unavailable.textContent).toContain('conversation choices require the session runtime')
    expect(screen.queryByRole('navigation', { name: zh['agent.workspace.sessions'] })).toBeNull()
    expect(screen.queryByRole('button', { name: zh['session.open'] })).toBeNull()
    fireEvent.click(within(unavailable).getByRole('button', { name: zh['editor.retry'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('conversation choices require the session runtime') })
    await act(async () => { await store.refresh() })
    expect(store.getSnapshot().bindings.map(binding => binding.sessionId).sort())
      .toEqual(['discussion-topic', 'manual-topic', 'task-topic'])
  } finally {
    await host.dispose()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

it('isolates actor drafts and rejects a previous actor’s delayed mounted-write response', async () => {
  const host = await api()
  const directory = await mkdtemp(join(tmpdir(), 'space-identity-files-'))
  const release = Promise.withResolvers<undefined>()
  try {
    await host.ctx.plugin(Persistence, { root: join(directory, 'sessions'), compression: 'none' })
    await host.ctx.plugin(WorkspaceRegistry)
    const file = join(directory, 'notes.md')
    await writeFile(file, 'Original')
    const workspace = await host.ctx.workspaceRegistry.create(directory, 'Notes')
    const created = await host.api.createSpace({ title: 'Actors', mountWorkspaceId: workspace.id })
    if (!created.ok) throw new Error(created.error.message)
    const space = created.value.space
    const adopted = await host.api.adopt({ actorId: 'owner', spaceId: space.id, relativePath: 'notes.md', title: 'Notes' })
    if (!adopted.ok) throw new Error(adopted.error.message)
    const page = adopted.value.page
    const guest = await host.space.inviteMember(space.id, 'owner', 'Guest', 'member', 'guest-password')
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Partner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    await host.space.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      sessionId: 'owner-history', purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectPage(page.id)
    store.updateTitleDraft(page.id, 'Owner private title', page.title)
    const entered = Promise.withResolvers<undefined>()
    const external = host.space.appendRevision(page.id, page.headRevisionId, { text: 'External revision' }, {
      writeMountedFile: async () => {
        entered.resolve(undefined)
        await release.promise
        await writeFile(file, 'External revision')
        const bytes = await readFile(file)
        return { digest: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.byteLength }
      },
    })
    await entered.promise
    const writing = store.saveDocument(page.id, 'Owner unsaved content', [], page.headRevisionId)
    await waitFor(() => { expect(store.getSnapshot().documentDrafts[page.id]?.text).toBe('Owner unsaved content') })
    const oldRead = store.refresh()
    await store.login('Guest', 'guest-password')
    expect(store.getSnapshot().actorId).toBe(guest.principalId)
    expect(store.getSnapshot().bindings).toEqual([])
    expect(store.getSnapshot().documentDrafts).toEqual({})
    expect(store.getSnapshot().titleDrafts).toEqual({})
    expect(store.hasUnsavedChanges()).toBe(true)
    store.updateTitleDraft(page.id, 'Guest private title', page.title)
    release.resolve(undefined)
    await external
    await writing
    await oldRead
    expect(store.getSnapshot().actorId).toBe(guest.principalId)
    expect(store.getSnapshot().error).toBeNull()
    expect(store.getSnapshot().titleDrafts[page.id]?.title).toBe('Guest private title')
    expect(store.getSnapshot().documentDrafts).toEqual({})
    store.signOut()
    expect(store.getSnapshot().snapshot).toBeNull()
    expect(store.getSnapshot().bindings).toEqual([])
    await waitFor(() => { expect(store.getSnapshot().status).toBe('ready') })
    expect(store.getSnapshot().titleDrafts[page.id]?.title).toBe('Owner private title')
    expect(store.getSnapshot().documentDrafts[page.id]).toMatchObject({ text: 'Owner unsaved content', status: 'error' })
    expect(store.getSnapshot().bindings.map(binding => binding.sessionId)).toEqual(['owner-history'])
    await store.login('Guest', 'guest-password')
    expect(store.getSnapshot().titleDrafts[page.id]?.title).toBe('Guest private title')
    expect(store.getSnapshot().documentDrafts).toEqual({})
    expect(await readFile(file, 'utf8')).toBe('External revision')
  } finally {
    release.resolve(undefined)
    await host.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
