// @vitest-environment jsdom
/** Reference presentations retain original page identities and authorization. */
import { useMemo, useState, useSyncExternalStore } from 'react'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { contentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { proseBlock } from '@moonweaveai/cantilune-space/types'
import { contentReferenceAccessKey } from '../src/client/reference-access.ts'
import { SpaceLinkedContent, type ResolveLinkedContent } from '../src/client/SpaceLinkedContent.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'
import type { LoadContentReferences } from '../src/client/SpaceReferenceBrowser.tsx'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const dispose of disposers.splice(0).reverse()) await dispose() })

it('keeps the conversation title distinct from its agent and reads earlier original messages inside a full reference', async () => {
  const reference = { type: 'session' as const, sessionId: 'conversation' }
  const url = contentReferenceLink(reference)
  const recent = contentReferenceLink({ ...reference, seq: 8 })
  const earlier = contentReferenceLink({ ...reference, seq: 2 })
  const resolve: ResolveLinkedContent = async () => ({ kind: 'session', reference, url, title: 'Research conversation',
    spaceId: 'space', location: 'Research / Reviewer', agent: { name: 'Reviewer', duty: 'Verify the evidence', avatar: { kind: 'emoji', value: '🔎' } },
    body: { kind: 'text', text: 'Recent answer', mediaType: 'text/plain' }, selectedText: null })
  const load: LoadContentReferences = async (_query, _parent, before) => before === undefined
    ? { candidates: [{ kind: 'session', url: recent, label: 'Recent **original** answer' }], truncated: true, nextBeforeSeq: 5 }
    : { candidates: [{ kind: 'session', url: earlier, label: 'Earlier original question' }], truncated: false }
  let opened = ''
  let saved: SpaceBlock | undefined
  function Reference() {
    const [block, setBlock] = useState<Extract<SpaceBlock, { type: 'linkedContent' }>>({ id: 'session-link', type: 'linkedContent',
      url, label: 'Research conversation', display: 'reference', width: 'full' })
    return <SpaceLinkedContent block={block} t={key => en[key]} locked={false} resolveContentReference={resolve}
      loadContentReferences={load} onOpenReference={async (value) => { opened = value }}
      referenceIdentities={[{ pageId: 'agent', sessionId: 'conversation', name: 'Reviewer', responsibility: 'Old duty', icon: null }]}
      onChange={(next) => { saved = proseBlock.parse(next); if (next.type === 'linkedContent') setBlock(next) }} />
  }
  render(<Reference />)
  expect(await screen.findByText('Verify the evidence')).toBeTruthy()
  expect(screen.getByTitle('Research conversation')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['linkedContent.layout'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['linkedContent.card'] }))
  expect(saved).toMatchObject({ display: 'card', width: 'third', url })
  fireEvent.click(screen.getByRole('button', { name: en['linkedContent.layout'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['linkedContent.full'] }))
  const body = await waitFor(() => {
    const region = screen.getAllByRole('region', { name: 'Research conversation' }).find(item => item.tabIndex === 0)
    expect(region).toBeTruthy()
    return region!
  })
  expect(await within(body).findByText('original')).toBeTruthy()
  fireEvent.click(within(body).getByRole('button', { name: en['reference.earlier'] }))
  expect(await within(body).findByText('Earlier original question')).toBeTruthy()
  expect(within(body).queryByRole('button', { name: en['reference.earlier'] })).toBeNull()
  fireEvent.click(within(body).getAllByRole('button', { name: en['reference.openSource'] })[0]!)
  expect(opened).toBe(earlier)
})

it('shows a file basename with its complete path and preserves code fences in its full source preview', async () => {
  const reference = { type: 'project' as const, spaceId: 'space', mountId: 'project', path: 'src/deep/example.ts', kind: 'file' as const }
  const source = 'export const fence = "```";\nexport const ready = true'
  const resolve: ResolveLinkedContent = async () => ({ kind: 'project', reference, url: contentReferenceLink(reference), title: 'example.ts',
    location: 'Project / src/deep', pinned: false, digest: 'digest', writable: true, selectedText: null,
    body: { kind: 'text', text: source, mediaType: 'text/plain' } })
  render(<SpaceLinkedContent block={{ id: 'file-link', type: 'linkedContent', url: contentReferenceLink(reference), label: 'example.ts',
    display: 'full', width: 'full' }} t={key => en[key]} locked resolveContentReference={resolve} onChange={() => { throw new Error('Read only') }} />)
  expect(await screen.findByTitle('Project / src/deep / example.ts')).toBeTruthy()
  await waitFor(() => { expect(document.querySelector('pre code')?.textContent?.trim()).toBe(source) })
})

async function fixture() {
  const host = await api(); disposers.push(host.dispose)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Sources')
  await store.createPage('content', 'Original document')
  const spaceId = store.getSnapshot().spaceId!
  const pageId = store.getSnapshot().pageId!
  const controller = host.ctx.spaceController
  await controller.editBlocks({ pageId, authorId: 'owner', expectedHeadId: host.space.snapshot(spaceId).pages[0]!.headRevisionId,
    blocks: [{ id: 'paragraph', type: 'paragraph', text: 'Original source contents' }] })
  const url = contentReferenceLink({ type: 'page', spaceId, pageId })
  return { host, store, spaceId, pageId, controller, url }
}

it('switches three presentations while retaining one link and follows a changed source revision', async () => {
  const { host, pageId, spaceId, controller, url } = await fixture()
  let refresh: (() => void) | undefined
  let saved: SpaceBlock | undefined
  const t = (key: keyof typeof en): string => en[key]
  const resolve = (reference: Parameters<typeof controller.resolveContentReference>[0]['reference']) => controller.resolveContentReference({ actorId: 'owner', reference })
  function Reference() {
    const [block, setBlock] = useState<Extract<SpaceBlock, { type: 'linkedContent' }>>({ id: 'reference', type: 'linkedContent',
      url, label: 'Original document', display: 'reference', width: 'third' })
    const [revision, setRevision] = useState(host.space.snapshot(spaceId).pages[0]!.headRevisionId)
    refresh = () => { setRevision(host.space.snapshot(spaceId).pages[0]!.headRevisionId) }
    return <SpaceLinkedContent block={block} t={t} locked={false} resolveContentReference={resolve}
      referenceRevisions={{ [pageId]: revision }}
      onChange={(next) => { saved = proseBlock.parse(next); if (next.type === 'linkedContent') setBlock(next) }} />
  }
  render(<Reference />)
  expect(await screen.findByText('Original source contents')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['linkedContent.layout'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['linkedContent.card'] }))
  expect(saved).toMatchObject({ url, display: 'card', width: 'third' })
  expect(screen.getByRole('heading', { name: 'Original document' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['linkedContent.layout'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['linkedContent.width.half'] }))
  expect(saved).toMatchObject({ url, width: 'half' })
  fireEvent.click(screen.getByRole('button', { name: en['linkedContent.layout'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['linkedContent.full'] }))
  expect(saved).toMatchObject({ url, display: 'full' })
  await controller.editBlocks({ pageId, authorId: 'owner', expectedHeadId: host.space.snapshot(spaceId).pages[0]!.headRevisionId,
    blocks: [{ id: 'paragraph', type: 'paragraph', text: 'Updated at original source' }] })
  act(() => { refresh?.() })
  expect(await screen.findByText('Updated at original source')).toBeTruthy()
  expect(screen.queryByText('Original source contents')).toBeNull()
  expect(host.space.snapshot(spaceId).pages).toHaveLength(1)
})

it('reports unauthorized access without exposing original contents', async () => {
  const { controller, url } = await fixture()
  render(<SpaceLinkedContent block={{ id: 'reference', type: 'linkedContent', url, label: 'Original document', display: 'full', width: 'full' }}
    locked t={key => en[key]} onChange={() => { throw new Error('Read-only reference') }}
    resolveContentReference={reference => controller.resolveContentReference({ actorId: 'unknown-person', reference })} />)
  await waitFor(() => { expect(screen.getByRole('alert')).toBeTruthy() })
  expect(screen.queryByText('Original source contents')).toBeNull()
})

it('validates persisted reference targets and chart widths without accepting executable links', () => {
  expect(proseBlock.safeParse({ id: 'unsafe', type: 'linkedContent', url: 'javascript:alert(1)', label: 'x', display: 'full', width: 'full' }).success).toBe(false)
  expect(proseBlock.safeParse({ id: 'graph', type: 'diagram', format: 'echarts', source: '{}', title: '', width: 'quarter' }).success).toBe(false)
  expect(proseBlock.parse({ id: 'graph', type: 'diagram', format: 'mermaid', source: 'flowchart LR\nA-->B', title: '', width: 'half' })).toMatchObject({ format: 'mermaid', width: 'half' })
})

it('expands the original directory inside a full reference and opens a deeply nested file without importing pages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-linked-directory-'))
  disposers.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'source')
  await mkdir(join(directory, 'src', 'nested'), { recursive: true })
  await writeFile(join(directory, 'src', 'nested', 'main.ts'), 'export const ready = true')
  const { host, spaceId, controller } = await fixture()
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Project source')
  const { mount } = await controller.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Project source' })
  const reference = { type: 'project' as const, spaceId, mountId: mount.id, path: '', kind: 'directory' as const }
  let opened: string | undefined
  const before = host.space.snapshot(spaceId).pages.length
  render(<SpaceLinkedContent block={{ id: 'folder', type: 'linkedContent', url: contentReferenceLink(reference),
    label: 'Project source', display: 'full', width: 'full' }} locked t={key => en[key]} onChange={() => { throw new Error('Read only') }}
  resolveContentReference={target => controller.resolveContentReference({ actorId: 'owner', reference: target })}
  loadContentReferences={(query, parent) => controller.referenceCandidates({ actorId: 'owner', spaceId, query, ...(parent === undefined ? {} : { parent }) })}
  onOpenReference={async (url) => { opened = url }} />)
  fireEvent.click(await screen.findByRole('button', { name: 'src' }))
  fireEvent.click(await screen.findByRole('button', { name: 'nested' }))
  fireEvent.click(await screen.findByRole('button', { name: 'main.ts' }))
  expect(opened).toBe(contentReferenceLink({ ...reference, path: 'src/nested/main.ts', kind: 'file' }))
  fireEvent.click(screen.getByRole('button', { name: en['project.mentionBack'] }))
  expect(await screen.findByRole('button', { name: 'nested' })).toBeTruthy()
  expect(host.space.snapshot(spaceId).pages).toHaveLength(before)
})

it('invalidates an already resolved fixed revision when current access is revoked, without following new source revisions', async () => {
  const { host, controller, spaceId, pageId } = await fixture()
  const original = host.space.snapshot(spaceId).pages[0]!.headRevisionId
  const guest = await host.space.inviteMember(spaceId, 'owner', 'Reader', 'guest', 'reader-password')
  await host.space.setAudience(pageId, 'private', 'owner')
  const grant = { pageId, actorId: 'owner', granteePrincipalId: guest.principalId, actions: ['read'] as const, expiresAt: null }
  const previewId = await host.space.share({ ...grant, previewId: null })
  await host.space.share({ ...grant, previewId })
  const url = contentReferenceLink({ type: 'page', spaceId, pageId, revisionId: original })
  let refresh: (() => void) | undefined
  let reads = 0
  const resolve: ResolveLinkedContent = async (reference) => {
    reads++
    return controller.resolveContentReference({ actorId: guest.principalId, reference })
  }
  const translate = (key: keyof typeof en) => en[key]
  function Reference() {
    const [snapshot, setSnapshot] = useState(host.space.snapshot(spaceId, guest.principalId))
    refresh = () => { setSnapshot(host.space.snapshot(spaceId, guest.principalId)) }
    const access = contentReferenceAccessKey(snapshot)
    const authorized = useMemo<ResolveLinkedContent>(() => (reference, signal) => resolve(reference, signal), [access])
    return <SpaceLinkedContent block={{ id: 'pinned', type: 'linkedContent', url, label: 'Original', display: 'full', width: 'full' }}
      locked t={translate} onChange={() => { throw new Error('Read only') }} resolveContentReference={authorized} />
  }
  render(<Reference />)
  await screen.findByText('Original source contents')
  await controller.editBlocks({ pageId, authorId: 'owner', expectedHeadId: original,
    blocks: [{ id: 'changed', type: 'paragraph', text: 'Newer private source' }] })
  act(() => { refresh?.() })
  expect(screen.getByText('Original source contents')).toBeTruthy()
  expect(reads).toBe(1)
  await host.space.revoke(pageId, guest.principalId)
  act(() => { refresh?.() })
  await screen.findByRole('alert')
  expect(screen.queryByText('Original source contents')).toBeNull()
  expect(screen.queryByText('Newer private source')).toBeNull()
})

it('rechecks a pinned source in another space after access events and reconnects while retaining it across ordinary saves', async () => {
  const { host, store, controller, spaceId, pageId } = await fixture()
  const original = host.space.snapshot(spaceId).pages[0]!.headRevisionId
  const guest = await host.space.inviteMember(spaceId, 'owner', 'Cross-space reader', 'guest', 'reader-password')
  await host.space.setAudience(pageId, 'private', 'owner')
  const grant = { pageId, actorId: 'owner', granteePrincipalId: guest.principalId, actions: ['read'] as const, expiresAt: null }
  const share = async (): Promise<void> => {
    const previewId = await host.space.share({ ...grant, previewId: null })
    if (previewId !== null) await host.space.share({ ...grant, previewId })
  }
  await share()
  await store.login('Cross-space reader', 'reader-password')
  const destination = await host.space.createSpace('Open workspace')
  await host.space.setMember(destination.id, guest.principalId, 'member')
  await store.selectSpace(destination.id)
  const access = contentReferenceAccessKey(store.getSnapshot().snapshot)
  const refreshes: Promise<void>[] = []
  const stop = host.ctx.on('space/changed', ({ reason }) => {
    store.invalidateReferenceAccess(reason)
    refreshes.push(store.refresh())
  })
  disposers.push(async () => { stop(); await Promise.all(refreshes) })
  let reads = 0
  const resolve: ResolveLinkedContent = async (reference) => {
    reads++
    return controller.resolveContentReference({ actorId: store.getSnapshot().actorId!, reference })
  }
  const translate = (key: keyof typeof en): string => en[key]
  const url = contentReferenceLink({ type: 'page', spaceId, pageId, revisionId: original })
  function Reference() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const key = contentReferenceAccessKey(state.snapshot)
    const authorized = useMemo<ResolveLinkedContent>(() => (reference, signal) => resolve(reference, signal),
      [key, state.referenceAccessVersion])
    return <SpaceLinkedContent block={{ id: 'cross-space', type: 'linkedContent', url, label: 'Original', display: 'full', width: 'full' }}
      locked t={translate} onChange={() => { throw new Error('Read only') }} resolveContentReference={authorized} />
  }
  render(<Reference />)
  await screen.findByText('Original source contents')
  await act(async () => {
    await controller.editBlocks({ pageId, authorId: 'owner', expectedHeadId: original,
      blocks: [{ id: 'changed', type: 'paragraph', text: 'Later source text' }] })
    await Promise.all(refreshes)
  })
  expect(contentReferenceAccessKey(store.getSnapshot().snapshot)).toBe(access)
  expect(reads).toBe(1)
  expect(screen.getByText('Original source contents')).toBeTruthy()
  await act(async () => { await host.space.revoke(pageId, guest.principalId); await Promise.all(refreshes) })
  await screen.findByRole('alert')
  expect(contentReferenceAccessKey(store.getSnapshot().snapshot)).toBe(access)
  expect(screen.queryByText('Original source contents')).toBeNull()
  expect(reads).toBe(2)
  await act(async () => { await share(); await Promise.all(refreshes) })
  await screen.findByText('Original source contents')
  expect(reads).toBe(3)
  act(() => { store.invalidateReferenceAccess(null) })
  await waitFor(() => { expect(reads).toBe(4) })
  await screen.findByText('Original source contents')
  expect(screen.queryByText('Later source text')).toBeNull()
})
