// @vitest-environment jsdom
/** Reference navigation uses real persistence and retains independently edited source buffers. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import type {} from '../../../api/space-controller/src/index.ts'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { SpaceScreenStore } from '../src/client/store.ts'
import { SpaceContentReference } from '../src/client/SpaceContentReference.tsx'
import { SpaceReferenceBrowser } from '../src/client/SpaceReferenceBrowser.tsx'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const dispose of disposers.splice(0).reverse()) await dispose() })
async function fixture() {
  const host = await api(); disposers.push(host.dispose)
  const controller = host.ctx.spaceController
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('References')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Source page')
  const pageId = store.getSnapshot().pageId!
  const revision = await controller.editBlocks({ pageId, authorId: 'owner', expectedHeadId: host.space.snapshot(spaceId).pages.find(page => page.id === pageId)!.headRevisionId,
    blocks: [{ id: 'source-paragraph', type: 'paragraph', text: 'Immutable source paragraph' }] })
  return { host, controller, store, spaceId, pageId, revision }
}

it('opens a pinned block without overwriting the current page or its revision', async () => {
  const { host, controller, store, spaceId, pageId } = await fixture()
  const revisionId = host.space.snapshot(spaceId).pages.find(page => page.id === pageId)!.headRevisionId
  const reference = { type: 'page' as const, spaceId, pageId, revisionId, anchor: { unit: 'block' as const, blockId: 'source-paragraph', start: 0, end: 9 } }
  const resolved = await controller.resolveContentReference({ actorId: 'owner', reference })
  await store.createPage('content', 'Destination page')
  const destinationId = store.getSnapshot().pageId
  await store.navigateReference(resolved)
  expect(store.getSnapshot().pageId).toBe(destinationId)
  expect(store.getSnapshot().contentNavigation?.destination).toBe('reference')
  expect(resolved.selectedText).toBe('Immutable')
  render(<SpaceContentReference resolved={resolved} t={key => en[key]} onOpen={async (url) => {
    const target = parseContentReferenceLink(url)
    if (target === null) throw new Error('Missing reference')
    await store.navigateReference(await controller.resolveContentReference({ actorId: 'owner', reference: target }))
  }} />)
  expect(screen.getByRole('blockquote', { name: en['reference.selection'] }).textContent).toContain('Immutable')
  fireEvent.click(screen.getByRole('button', { name: en['reference.openSource'] }))
  await waitFor(() => { expect(store.getSnapshot().pageId).toBe(pageId) })
  expect(store.getSnapshot().contentNavigation?.destination).toBe('page')
})

it('browses page descendants and inserts an exact block target rather than its parent', async () => {
  const { controller, store, spaceId, pageId } = await fixture()
  await store.createPage('content', 'Child document', pageId)
  const chosen: string[] = []
  render(<SpaceReferenceBrowser initial={{ kind: 'page', label: 'Source page', url: contentReferenceLink({ type: 'page', spaceId, pageId }) }}
    rect={new DOMRect(100, 100, 10, 20)} t={key => en[key]} onClose={() => { throw new Error('Not closing') }}
    load={(query, parent, beforeSeq) => controller.referenceCandidates({ actorId: 'owner', spaceId, query,
      ...(parent === undefined ? {} : { parent }), ...(beforeSeq === undefined ? {} : { beforeSeq }) })}
    onInsert={(item) => { chosen.push(item.url) }} />)
  expect(await screen.findByRole('menuitem', { name: /Child document/ })).toBeTruthy()
  fireEvent.click(await screen.findByRole('menuitem', { name: /Immutable source paragraph/ }))
  expect(parseContentReferenceLink(chosen[0]!)).toMatchObject({ type: 'page', pageId, anchor: { unit: 'block', blockId: 'source-paragraph' } })
})

it('opens linked project files without adopting them as pages or losing unsaved text', async () => {
  const { host, controller, store, spaceId } = await fixture()
  const root = await mkdtemp(join(tmpdir(), 'cantilune-reference-files-')); disposers.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project'); await mkdir(join(directory, 'nested'), { recursive: true })
  await writeFile(join(directory, 'nested', 'guide.md'), '# Live guide\nsecond line\n')
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const project = await host.ctx.workspaceRegistry.create(directory, 'Project')
  const attached = await controller.attachMount({ spaceId, directoryWorkspaceId: project.id, label: 'Project' })
  const reference = { type: 'project' as const, spaceId, mountId: attached.mount.id, path: 'nested/guide.md', kind: 'file' as const }
  const pageCount = host.space.snapshot(spaceId).pages.length
  await store.navigateReference(await controller.resolveContentReference({ actorId: 'owner', reference }))
  const key = projectTabKey(reference.mountId, reference.path)
  store.projects.editProjectFile(key, '# Local unsaved guide\n')
  const pinned = await controller.resolveContentReference({ actorId: 'owner', reference: { ...reference,
    digest: store.getSnapshot().projectWorkspaces![projectScope(spaceId, 'owner')]!.tabs[key]!.digest,
    anchor: { unit: 'line', start: 0, end: 1 } } })
  await store.navigateReference(pinned)
  expect(store.getSnapshot().contentNavigation?.destination).toBe('reference')
  expect(store.getSnapshot().projectWorkspaces![projectScope(spaceId, 'owner')]!.tabs[key]!.draft).toBe('# Local unsaved guide\n')
  expect(pinned.selectedText).toContain('# Live guide')
  expect(host.space.snapshot(spaceId).pages).toHaveLength(pageCount)
})
