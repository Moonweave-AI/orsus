// @vitest-environment jsdom
/** Space navigation and actions through the mounted Web sidebar. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import type {} from '@moonweaveai/dsh-api-session-controller/client'
import { assertSessionWireEvent } from '@moonweaveai/dsh-api-session-controller/src/client/session-wire-event.ts'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import * as DataFiles from '@moonweaveai/dsh-data-files'
import type { SessionCreateRequest, SessionFollowFrame, SessionFollowRequest, SessionPromptRequest } from '@moonweaveai/dsh-api-session-controller/types'
import type { WorkspaceFollowFrame } from '@moonweaveai/dsh-api-workspace-controller/types'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { Session } from '@moonweaveai/dsh-session'
import { SessionId } from '@moonweaveai/dsh-session/types'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { spaceDomainSpec } from '@moonweaveai/dsh-space'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import WorkspaceRegistry, { WorkspaceId } from '@moonweaveai/dsh-workspace'
import { en } from '../src/client/locales.ts'
import type { TeamCollaborationContext } from '../src/client/team-collaboration.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp }, { mount: true })

async function openSpaceTree(web: ReturnType<typeof within>): Promise<HTMLElement> {
  const sidebar = await web.findByRole('navigation', { name: en['nav.label'] }, { timeout: 5000 })
  const section = sidebar.querySelector(':scope > section[aria-label]')
  if (!(section instanceof HTMLElement)) throw new Error('The Space section did not mount')
  const toggle = within(section).getByRole('button', {
    name: en['space.treeTitle'].replace('{name}', section.getAttribute('aria-label') ?? ''),
  })
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return sidebar
}

type Queries = ReturnType<typeof within>

async function openLanding(sidebar: Queries, web: Queries): Promise<Queries> {
  fireEvent.click(sidebar.getByRole('button', { name: en['space.overview'] }))
  const quick = await web.findByRole('region', { name: en['space.homeQuick'] }, { timeout: 5000 })
  if (quick.parentElement === null) throw new Error('The Space landing did not mount')
  return within(quick.parentElement)
}

async function chooseSpaceCommand(sidebar: Queries, web: Queries, name: string): Promise<void> {
  const landing = await openLanding(sidebar, web)
  fireEvent.click(landing.getByRole('button', { name: en['space.more'] }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name }, { timeout: 5000 }))
}

async function openSettings(sidebar: Queries, web: Queries): Promise<void> {
  const landing = await openLanding(sidebar, web)
  fireEvent.click(landing.getByRole('button', { name: en['settings.heading'] }))
}

async function openMembers(sidebar: Queries, web: Queries): Promise<void> {
  await openSettings(sidebar, web)
  fireEvent.click(await web.findByRole('button', { name: en['space.membersEntryAction'] }, { timeout: 5000 }))
}

async function evidenceLibrary(mock: ClientTestFixtures['mock']) {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Evidence library')
  await host.space.createPage({ spaceId: space.id, title: 'First document', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'First stored document' })
  const target = await host.space.createPage({ spaceId: space.id, title: 'Field measurements', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'The field readings are retained.' })
  const visit = vi.fn(host.api.visitPage)
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot, 'space/readBody': host.api.readBody, 'space/visitPage': visit,
    'space/cite': host.api.cite, 'space/setCursor': host.api.setCursor,
  } })

  return { host, space, target, visit }
}

// The first client boot imports the full Web roster in this worker.
test('opens a saved page from the Web sidebar and selects the visible row', async ({ mock, start }) => {
  const { target, visit } = await evidenceLibrary(mock)
  const { container } = await start()
  if (container === undefined) throw new Error('The Web shell did not mount')
  const web = within(container)
  const sidebar = await openSpaceTree(web)
  const row = await within(sidebar).findByRole('button', { name: target.page.title }, { timeout: 5000 })
  expect(row.getAttribute('aria-current')).toBeNull()
  fireEvent.click(row)

  await within(sidebar).findByRole('button', { name: target.page.title, current: 'page' }, { timeout: 5000 })
  expect(await web.findByText('The field readings are retained.', {}, { timeout: 5000 })).toBeDefined()
  await expect.poll(() => visit.mock.calls, { timeout: 5000 }).toEqual([[{ pageId: target.page.id, principalId: 'owner' }]])
}, 240_000)

async function guardedHost() {
  const { dispose, ...host } = await api()
  let closing = false
  const admitted: Promise<unknown>[] = []
  const closed = { ok: false, error: new RemoteError('gateway/internal', 'The test Host is closing', {}) } as const
  function whileOpen<Request, Result>(handle: (request: Request) => Promise<RemoteResult<Result>>) {
    return (request: Request): Promise<RemoteResult<Result>> => {
      if (closing) return Promise.resolve(closed)
      const call = handle(request)
      admitted.push(call)
      return call
    }
  }

  return { ...host, whileOpen, async dispose() {
    closing = true
    await Promise.allSettled(admitted)
    await dispose()
  } }
}

test('keeps a block background when the document toolbar changes the foreground', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Annotated readings')
    const title = 'Measurement notes'
    const text = 'Retain the calibrated reading.'
    const { page, revision } = await host.space.createPage({
      spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text,
    })
    const block = revision.blocks?.[0]
    if (block === undefined) throw new Error('The retained document did not have a paragraph')
    const neighbor = await host.space.createPage({
      spaceId: space.id, title: 'Equipment notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
      text: 'The meter was checked.',
    })
    const setColor = vi.fn(host.api.setBlockColor)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/setBlockColor': whileOpen(setColor),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    fireEvent.click(await sidebar.findByRole('button', { name: title }, { timeout: 5000 }))
    const editor = await web.findByLabelText(en['body.placeholder'], {}, { timeout: 5000 })
    const surface = editor.parentElement
    const paragraph = (await within(editor).findByText(text, {}, { timeout: 5000 })).closest('p')
    if (surface === null || paragraph === null) throw new Error('The document did not render an editable paragraph')
    // jsdom needs layout coordinates for the block handle's hover hit test.
    Object.defineProperty(surface, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 400, 80) })
    Object.defineProperty(paragraph, 'getBoundingClientRect', { value: () => new DOMRect(30, 20, 300, 20) })
    const choose = async (label: string): Promise<void> => {
      fireEvent.mouseMove(paragraph, { clientX: 80, clientY: 30 })
      fireEvent.click(await within(surface).findByRole('button', { name: en['block.drag'] }, { timeout: 5000 }))
      fireEvent.click(await menus.findByRole('menuitem', { name: en['block.color'] }, { timeout: 5000 }))
      fireEvent.click(await menus.findByRole('button', { name: label }, { timeout: 5000 }))
    }
    const background = 'color-mix(in srgb, var(--shiki-token-constant) 16%, transparent)'
    const foreground = 'var(--dsw-alias-state-error-primary)'
    const target = { pageId: page.id, blockId: block.id }
    const styles = () => host.space.snapshot(space.id).blockStyles
    await choose(`${en['editor.color.background']}: ${en['editor.color.blue']}`)
    await expect.poll(styles, { timeout: 5000 }).toEqual([expect.objectContaining({ ...target, color: 'inherit', backgroundColor: background })])
    await expect.poll(() => paragraph.style.color, { timeout: 5000 }).toBe('inherit')
    await choose(`${en['editor.color.foreground']}: ${en['editor.color.red']}`)
    await expect.poll(() => paragraph.style.color, { timeout: 5000 }).toBe(foreground)
    expect(setColor.mock.calls).toStrictEqual([
      [{ ...target, color: 'inherit', backgroundColor: background }],
      [{ ...target, color: foreground }],
    ])
    expect(styles()).toEqual([expect.objectContaining({ ...target, color: foreground, backgroundColor: background })])

    fireEvent.click(sidebar.getByRole('button', { name: neighbor.page.title }))
    await web.findByText('The meter was checked.', {}, { timeout: 5000 })
    fireEvent.click(sidebar.getByRole('button', { name: title }))
    const reopened = (await web.findByText(text, {}, { timeout: 5000 })).closest('p')
    await expect.poll(() => reopened?.style.color, { timeout: 5000 }).toBe(foreground)
    expect(host.space.snapshot(space.id).pages.find(item => item.id === page.id)?.headRevisionId).toBe(revision.id)
    expect(styles()).toEqual([expect.objectContaining({ ...target, color: foreground, backgroundColor: background })])
  } finally {
    await host.dispose()
  }
}, 60_000)

test('filters Space inbox notices, opens their page, and archives the retained notices', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Field team')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: discussed, revision } = await controller.createPage({ ...record, title: 'Field notes',
      text: 'Keep the original measurement evidence.' })
    const { page: updated } = await controller.createPage({ ...record, title: 'Prior handoff', text: 'The report is ready for review.' })
    const comment = 'Check the meter calibration before publishing.'
    const block = revision.blocks?.[0]
    if (block === undefined) throw new Error('The discussion did not retain a paragraph')
    await controller.addComment({ pageId: discussed.id, revisionId: revision.id, anchor: block.id, anchorUnit: 'block', body: comment, authorId: 'owner' })
    const updateTitle = 'Review handoff'
    await controller.updatePage({ pageId: updated.id, actorId: 'owner', title: updateTitle, expectedHeadId: updated.headRevisionId })
    const notices = () => host.space.snapshot(space.id).notices
    expect(notices()).toHaveLength(2)
    expect(notices().map(item => item.kind).sort()).toEqual(['comment', 'update'])
    const mark = vi.fn(host.api.markNotices)
    const visit = vi.fn(host.api.visitPage)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(visit),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/markNotices': whileOpen(mark),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = within(await openSpaceTree(web))
    const openInbox = async () => {
      await chooseSpaceCommand(sidebar, web, en['shell.inbox'])
      const heading = await web.findByRole('heading', { name: en['shell.inbox'], level: 1 }, { timeout: 5000 })
      const section = heading.closest('section')
      if (section === null) throw new Error('The Inbox did not render a section')
      return within(section)
    }

    const commentNotice = { name: (name: string) => name.includes(comment) }
    const updateNotice = { name: (name: string) => name.includes(updateTitle) }
    const inbox = await openInbox()
    expect(inbox.getByRole('button', commentNotice)).toBeDefined()
    expect(inbox.getByRole('button', updateNotice)).toBeDefined()
    fireEvent.click(inbox.getByRole('button', { name: en['inbox.assignment'] }))
    expect(inbox.getByText(en['inbox.empty'])).toBeDefined()
    fireEvent.click(inbox.getByRole('button', { name: en['inbox.comment'] }))
    expect(inbox.queryByRole('button', updateNotice)).toBeNull()
    fireEvent.click(inbox.getByRole('button', commentNotice))
    await web.findByText('Keep the original measurement evidence.', {}, { timeout: 5000 })
    await expect.poll(() => visit.mock.calls, { timeout: 5000 }).toEqual([[{ pageId: discussed.id, principalId: 'owner' }]])

    const reopened = await openInbox()
    fireEvent.click(reopened.getByRole('button', { name: en['shell.read'] }))
    await expect.poll(() => notices().filter(item => item.readAt !== null && item.archivedAt === null), { timeout: 5000 }).toHaveLength(2)
    expect(reopened.getByRole('button', commentNotice)).toBeDefined()
    fireEvent.click(reopened.getByRole('button', { name: en['shell.archiveInbox'] }))
    await reopened.findByText(en['inbox.empty'], {}, { timeout: 5000 })
    expect(reopened.queryByRole('button', commentNotice)).toBeNull()
    expect(reopened.queryByRole('button', updateNotice)).toBeNull()
    expect(notices().filter(item => item.readAt !== null && item.archivedAt !== null)).toHaveLength(2)
    expect(mark.mock.calls).toEqual([
      [{ spaceId: space.id, actorId: 'owner', archived: false }],
      [{ spaceId: space.id, actorId: 'owner', archived: true }],
    ])
  } finally {
    await host.dispose()
  }
}, 60_000)

test('retries a stale Space policy edit after the current settings arrive', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Field team policy')
    const { settings } = space
    const save = vi.fn(host.api.updateSettings)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/updateSettings': whileOpen(save),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = within(await openSpaceTree(web))
    await openSettings(sidebar, web)
    fireEvent.click(await web.findByText(en['space.policies'], { selector: 'summary' }, { timeout: 5000 }))
    const settingsPanel = within(await web.findByRole('tabpanel', { name: en['space.general'] }, { timeout: 5000 }))
    const label = { name: en['settings.cross'] }
    const initiallyConfirmed = settings.confirm.crossSpace === 'confirm'
    const crossSpace = await settingsPanel.findByRole('switch', { ...label, checked: initiallyConfirmed }, { timeout: 5000 })
    const inherited = { name: en['settings.read'] }
    expect(settingsPanel.getByRole('switch', { ...inherited, checked: true })).toBeDefined()

    const changed = vi.fn<(event: { spaceId: string; reason: string }) => void>()
    const stop = host.ctx.on('space/changed', (event) => {
      if (event.spaceId === space.id && event.reason === 'settings') changed(event)
    })
    const concurrent = await host.ctx.spaceController.updateSettings({
      spaceId: space.id, expectedRevision: settings.revision, memberCanReadInherited: false,
    }).finally(stop)
    const retained = () => host.space.snapshot(space.id).space.settings
    const policy = { ...settings.confirm, crossSpace: initiallyConfirmed ? 'auto' as const : 'confirm' as const }
    fireEvent.click(crossSpace)
    await web.findByText('settings revision is stale', {}, { timeout: 5000 })
    expect(settingsPanel.getByRole('switch', { ...label, checked: initiallyConfirmed })).toBeDefined()
    expect(retained()).toEqual({ ...settings, revision: concurrent.revision, memberCanReadInherited: false })
    expect(save).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, expectedRevision: settings.revision, confirm: policy })

    const event = changed.mock.calls[0]?.[0]
    if (event === undefined) throw new Error('The competing settings edit did not emit an invalidation')
    mock.streams.push('$events', { type: 'emit', event: 'space/changed', args: [event] })
    await settingsPanel.findByRole('switch', { ...inherited, checked: false }, { timeout: 5000 })
    fireEvent.click(settingsPanel.getByRole('switch', { ...label, checked: initiallyConfirmed }))
    await settingsPanel.findByRole('switch', { ...label, checked: !initiallyConfirmed }, { timeout: 5000 })
    expect(retained()).toEqual({ ...settings, revision: concurrent.revision + 1, memberCanReadInherited: false, confirm: policy })

    const organization = { name: en['settings.org'] }
    const initiallyOwner = settings.orgStructureMinRole === 'owner'
    const organizationPolicy = settingsPanel.getByRole('switch', { ...organization, checked: initiallyOwner })
    await expect.poll(() => organizationPolicy.hasAttribute('disabled'), { timeout: 5000 }).toBe(false)
    fireEvent.click(organizationPolicy)
    await settingsPanel.findByRole('switch', { ...organization, checked: !initiallyOwner }, { timeout: 5000 })
    const orgStructureMinRole = initiallyOwner ? 'admin' : 'owner'
    expect(retained()).toEqual({ ...settings, revision: concurrent.revision + 2,
      memberCanReadInherited: false, confirm: policy, orgStructureMinRole })
    expect(save.mock.calls.slice(1)).toEqual([
      [{ spaceId: space.id, expectedRevision: concurrent.revision, confirm: policy }],
      [{ spaceId: space.id, expectedRevision: concurrent.revision + 1, orgStructureMinRole }],
    ])
  } finally {
    await host.dispose()
  }
}, 60_000)

test('restores a duplicated page after cancelling Empty Trash and purges it only after confirmation', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Field notebook')
    const text = 'Keep this calibration evidence.'
    const { page: original, revision } = await host.space.createPage({
      spaceId: space.id, title: 'Calibration record', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text,
    })
    const duplicate = vi.fn(host.api.duplicatePage)
    const trash = vi.fn(host.api.trashPage)
    const restore = vi.fn(host.api.untrashPage)
    const sweep = vi.fn(host.api.sweepTrash)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/duplicatePage': whileOpen(duplicate), 'space/trashPage': whileOpen(trash),
      'space/untrashPage': whileOpen(restore), 'space/sweepTrash': whileOpen(sweep),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    const originalRow = await sidebar.findByRole('button', { name: original.title }, { timeout: 5000 })
    fireEvent.click(originalRow)
    await web.findByText(text, {}, { timeout: 5000 })
    const toolbar = () => {
      const pageHeader = web.getByRole('button', { name: en['page.menu'] }).closest('header')
      if (pageHeader === null) throw new Error('The page did not render its toolbar')
      return within(pageHeader)
    }
    const choosePageAction = async (name: string): Promise<void> => {
      fireEvent.click(toolbar().getByRole('button', { name: en['page.menu'] }))
      fireEvent.click(await menus.findByRole('menuitem', { name }, { timeout: 5000 }))
    }
    await choosePageAction(en.duplicate)
    const snapshot = () => host.space.snapshot(space.id)
    const copyPage = () => snapshot().pages.find(item => item.sourcePageId === original.id)
    await expect.poll(() => copyPage()?.id, { timeout: 5000 }).toBeDefined()
    const copy = copyPage()
    if (copy === undefined) throw new Error('Duplicate did not persist a copy')
    expect(copy.id).not.toBe(original.id)
    expect(copy.headRevisionId).not.toBe(revision.id)
    expect(copy.sourceRevisionId).toBe(revision.id)
    const copyRevision = () => snapshot().revisions.find(item => item.id === copy.headRevisionId)
    expect(copyRevision()).toMatchObject({ text, blocks: revision.blocks })
    const copyName = { name: copy.title }
    const copyRow = await sidebar.findByRole('button', copyName, { timeout: 5000 })
    expect(duplicate).toHaveBeenCalledExactlyOnceWith({ pageId: original.id })
    fireEvent.click(copyRow)
    await expect.poll(() => web.queryByRole('textbox', { name: en['title.placeholder'] })?.textContent, { timeout: 5000 })
      .toContain(copy.title)

    await choosePageAction(en.trash)
    await expect.poll(() => sidebar.queryByRole('button', copyName), { timeout: 5000 }).toBeNull()
    expect(trash).toHaveBeenCalledExactlyOnceWith({ pageId: copy.id })
    expect(copyPage()?.lifecycle).toBe('trashed')
    expect(host.space.getPage(original.id)).toMatchObject({ lifecycle: 'active', headRevisionId: revision.id })

    const openTrash = async (): Promise<void> => {
      fireEvent.click(await sidebar.findByRole('button', { name: new RegExp(`^${en['space.pageTrash']}`, 'u') }, { timeout: 5000 }))
    }
    await openTrash()
    const restoreName = { name: `${en.restore} ${copy.title}` }
    const restoreCopy = await web.findByRole('button', restoreName, { timeout: 5000 })
    const openSweep = async () => {
      fireEvent.click(web.getByRole('button', { name: en['space.trashSweep'] }))
      return within(await menus.findByRole('dialog', { name: en['space.trashSweepConfirm'] }, { timeout: 5000 }))
    }
    const cancelled = await openSweep()
    expect(sweep).not.toHaveBeenCalled()
    fireEvent.click(cancelled.getByText(en['confirm.cancel'], { selector: 'button' }))
    expect(sweep).not.toHaveBeenCalled()
    expect(copyPage()?.lifecycle).toBe('trashed')
    expect(web.getByRole('button', restoreName)).toBe(restoreCopy)

    fireEvent.click(restoreCopy)
    await sidebar.findByRole('button', copyName, { timeout: 5000 })
    expect(web.queryByRole('button', restoreName)).toBeNull()
    expect(restore).toHaveBeenCalledExactlyOnceWith({ pageId: copy.id })
    expect(copyPage()).toMatchObject({ lifecycle: 'active', headRevisionId: copy.headRevisionId })
    expect(copyRevision()).toMatchObject({ text, blocks: revision.blocks })
    expect(host.space.getPage(original.id)).toMatchObject({ lifecycle: 'active', headRevisionId: revision.id })

    fireEvent.click(sidebar.getByRole('button', copyName))
    await expect.poll(() => web.queryByRole('textbox', { name: en['title.placeholder'] })?.textContent, { timeout: 5000 })
      .toContain(copy.title)
    await choosePageAction(en.trash)
    await expect.poll(() => copyPage()?.lifecycle, { timeout: 5000 }).toBe('trashed')
    await openTrash()
    const accepted = await openSweep()
    const hold = accepted.getByRole('button', { name: en['space.trashSweep'] })
    fireEvent.keyDown(hold, { key: ' ' })
    await expect.poll(() => copyPage()?.lifecycle, { timeout: 5000 }).toBe('purged')
    expect(sweep).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, now: expect.any(String), all: true })
    expect(await sweep.mock.results[0]?.value).toMatchObject({ ok: true, value: { purged: 1 } })
    expect(host.space.listRevisions(copy.id).find(item => item.id === copy.headRevisionId)).toMatchObject({ text: null, blocks: [] })
    expect(host.space.getPage(original.id)).toMatchObject({ lifecycle: 'active', headRevisionId: revision.id })
  } finally {
    await host.dispose()
  }
}, 60_000)

test('cancels a private page share preview and confirms the retained edit grant', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Shared field reports')
    const guest = await host.space.inviteMember(space.id, null, 'Evidence reviewer', 'guest', 'fixture-reviewer')
    const { page, revision } = await host.space.createPage({
      spaceId: space.id, title: 'Private field report', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Initial field report.',
    })
    const currentText = 'The calibration review is ready.'
    const current = await host.space.appendRevision(page.id, revision.id, { text: currentText })
    await host.space.setAudience(page.id, 'private', 'owner')
    const readable = () => host.space.resolveReadableRevision(page.id, guest.principalId)
    const snapshot = () => host.space.snapshot(space.id)
    const domain = host.ctx.storageDomain.get(spaceDomainSpec.name)
    if (domain === undefined) throw new Error('The Space ledger was unavailable')
    const grantTable = domain.table('grants')
    const grants = () => ({
      visible: snapshot().grants.toSorted((left, right) => left.id.localeCompare(right.id)),
      stored: [...grantTable.entries()].sort(([left], [right]) => left.localeCompare(right)),
    })
    const baselineGrants = grants()
    expect(readable()).toBeUndefined()
    const share = vi.fn(host.api.sharePage)
    const reject = vi.fn(host.api.rejectPreview)
    const listHistory = vi.fn(host.api.pageRevisions)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/pageRevisions': whileOpen(listHistory), 'space/sharePage': whileOpen(share), 'space/rejectPreview': whileOpen(reject),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    fireEvent.click(await sidebar.findByRole('button', { name: page.title }, { timeout: 5000 }))
    await web.findByText(currentText, {}, { timeout: 5000 })
    fireEvent.click(web.getByRole('button', { name: en['page.share'] }))
    const form = within(await menus.findByRole('dialog', { name: en['page.share'] }, { timeout: 5000 }))
    const choose = async (field: string, choice: string): Promise<void> => {
      fireEvent.click(form.getByRole('button', { name: field }))
      fireEvent.click(await menus.findByRole('menuitem', { name: choice }, { timeout: 5000 }))
    }
    fireEvent.click(form.getByRole('button', { name: en['share.pin'] }))
    expect(await menus.findByRole('menuitem', { name: String(revision.sequence) }, { timeout: 5000 })).toBeDefined()
    expect(menus.getByRole('menuitem', { name: String(current.sequence) })).toBeDefined()
    fireEvent.click(menus.getByRole('menuitem', { name: en['share.pin'] }))
    expect(listHistory).toHaveBeenCalledExactlyOnceWith({ pageId: page.id, actorId: 'owner', beforeSequence: null })
    await choose(en['share.person'], guest.name)
    await choose(en['share.level'], en['share.edit'])
    const expiry = '2099-01-02T12:34'
    fireEvent.change(form.getByLabelText(en['share.expiry']), { target: { value: expiry } })

    const confirmation = { name: en['confirm.title'] }
    const request = { pageId: page.id, granteePrincipalId: guest.principalId, actorId: 'owner', level: 'edit',
      pinRevisionId: null, expiresAt: new Date(expiry).toISOString() }
    const prepare = async () => {
      fireEvent.click(form.getByRole('button', { name: en['share.save'] }))
      const dialog = within(await menus.findByRole('dialog', confirmation, { timeout: 5000 }))
      expect(dialog.getByText(en['confirm.share'])).toBeDefined()
      expect(readable()).toBeUndefined()
      expect(grants()).toStrictEqual(baselineGrants)
      const preview = snapshot().previews.find(item => item.pageId === page.id && item.op === 'share' && item.status === 'open')
      if (preview === undefined) throw new Error('The share did not retain a review preview')
      return { dialog, preview }
    }
    const cancelled = await prepare()
    fireEvent.click(cancelled.dialog.getByText(en['confirm.cancel'], { selector: 'button' }))
    await expect.poll(() => menus.queryByRole('dialog', confirmation), { timeout: 5000 }).toBeNull()
    expect(reject).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: 'owner', previewId: cancelled.preview.id })
    expect(snapshot().previews.find(item => item.id === cancelled.preview.id)?.status).toBe('rejected')
    expect(readable()).toBeUndefined()
    expect(grants()).toStrictEqual(baselineGrants)

    const accepted = await prepare()
    expect(accepted.preview.id).not.toBe(cancelled.preview.id)
    fireEvent.click(accepted.dialog.getByRole('button', { name: en['confirm.apply'] }))
    await expect.poll(() => menus.queryByRole('dialog', confirmation), { timeout: 5000 }).toBeNull()
    expect(share.mock.calls).toEqual([
      [{ ...request, previewId: null }], [{ ...request, previewId: null }], [{ ...request, previewId: accepted.preview.id }],
    ])
    expect(snapshot().previews.find(item => item.id === accepted.preview.id)?.status).toBe('consumed')
    expect(snapshot().grants).toContainEqual(expect.objectContaining({ pageId: page.id, granteePrincipalId: guest.principalId,
      actions: ['read', 'comment', 'write'], pinRevisionId: null, expiresAt: request.expiresAt, revokedAt: null }))
    expect(readable()?.id).toBe(current.id)
    expect(() => host.space.assertPageAction(page.id, guest.principalId, 'write')).not.toThrow()
  } finally {
    await host.dispose()
  }
}, 60_000)

test('invites, promotes, and signs in a Space administrator who removes a guest', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Membership review')
    const observer = await host.space.inviteMember(space.id, null, 'Former observer', 'guest', 'fixture-observer')
    const invite = vi.fn(host.api.inviteMember)
    const login = vi.fn(host.api.login)
    const verifyInvitation = vi.fn(host.api.verifyInvitation)
    const setRole = vi.fn(host.api.setRole)
    const remove = vi.fn(host.api.removeMember)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/inviteMember': whileOpen(invite), 'space/login': whileOpen(login), 'space/verifyInvitation': whileOpen(verifyInvitation), 'space/setRole': whileOpen(setRole),
      'space/removeMember': whileOpen(remove),
    } })

    const client = await start()
    if (client.container === undefined) throw new Error('The Web shell did not mount')
    const web = within(client.container)
    const menus = within(document.body)
    const sidebar = await openSpaceTree(web)
    await openMembers(within(sidebar), web)
    fireEvent.click(await web.findByRole('button', { name: en['space.inviteMember'] }, { timeout: 5000 }))
    const fields = within(await menus.findByRole('dialog', { name: en['space.inviteMember'] }, { timeout: 5000 }))
    const inviteButton = fields.getByRole('button', { name: en['member.invite'] })
    expect(inviteButton).toHaveProperty('disabled', true)

    const name = 'New administrator'
    const password = 'fixture-invite'
    const replacement = 'fixture-chosen-password'
    const email = 'administrator@example.invalid'
    fireEvent.change(fields.getByRole('textbox', { name: en['member.name'] }), { target: { value: name } })
    fireEvent.change(fields.getByRole('textbox', { name: en['space.inviteEmail'] }), { target: { value: email } })
    fireEvent.change(fields.getByLabelText(en['space.inviteTemporary']), { target: { value: password } })
    fireEvent.click(fields.getByRole('button', { name: en['member.role'] }))
    fireEvent.click(await menus.findByRole('menuitem', { name: en['role.guest'] }, { timeout: 5000 }))
    fireEvent.click(inviteButton)
    const receipt = within(await menus.findByRole('dialog', { name: en['space.inviteReady'] }, { timeout: 5000 }))
    fireEvent.click(receipt.getByRole('button', { name: en['space.inviteDone'] }))
    const member = await web.findByText(name, { exact: true }, { timeout: 5000 })
    const row = member.closest('tr')
    if (row === null) throw new Error('The invited member did not render a member row')
    const invited = host.space.snapshot(space.id).principals.find(principal => principal.displayName === name)
    if (invited === undefined) throw new Error('The invite did not create a principal')
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === invited.id)?.role).toBe('guest')
    expect(invite).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null, name, email, password, role: 'guest' })

    const role = within(row).getByRole('button', { name: en['member.role'] })
    expect(role.textContent).toContain(en['role.guest'])
    fireEvent.click(role)
    fireEvent.click(await menus.findByRole('menuitem', { name: en['role.admin'] }, { timeout: 5000 }))
    await expect.poll(() => role.textContent, { timeout: 5000 }).toContain(en['role.admin'])
    expect(setRole).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: 'owner', principalId: invited.id, role: 'admin' })
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === invited.id)?.role).toBe('admin')

    fireEvent.click(web.getByRole('button', { name: en['member.login'] }))
    const signIn = within(await menus.findByRole('dialog', { name: en['space.loginTitle'].replace('{space}', space.title) }, { timeout: 5000 }))
    expect(signIn.getByRole('textbox', { name: en['space.joinLoginName'] })).toBeDefined()
    fireEvent.click(signIn.getByRole('button', { name: en['space.joinUseInvitation'] }))
    fireEvent.change(signIn.getByRole('textbox', { name: en['space.inviteEmail'] }), { target: { value: email } })
    fireEvent.change(signIn.getByLabelText(en['space.inviteTemporary']), { target: { value: password } })
    fireEvent.click(signIn.getByRole('button', { name: en['member.login'] }))
    const changePassword = within(await menus.findByRole('dialog', { name: en['space.joinChoose'] }, { timeout: 5000 }))
    expect(verifyInvitation).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, email, password })
    expect(login).not.toHaveBeenCalled()
    fireEvent.change(changePassword.getByLabelText(en['space.joinNewPassword'], { exact: true }), { target: { value: replacement } })
    fireEvent.change(changePassword.getByLabelText(en['space.joinRepeat'], { exact: true }), { target: { value: replacement } })
    fireEvent.click(changePassword.getByRole('button', { name: en['space.joinEnter'] }))
    await web.findByRole('region', { name: en['space.homeQuick'] }, { timeout: 5000 })
    const signedSidebar = await openSpaceTree(web)
    await openMembers(within(signedSidebar), web)
    await menus.findByText(en['member.signed'].replace('{name}', name), {}, { timeout: 5000 })
    expect(login).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, name: email, password, replacement })
    const memberActions = en['space.memberActions'].replace('{name}', 'Former observer')
    fireEvent.click(await web.findByRole('button', { name: memberActions }, { timeout: 5000 }))
    fireEvent.click(await menus.findByRole('menuitem', { name: en['member.remove'] }, { timeout: 5000 }))
    const removal = within(await menus.findByRole('dialog',
      { name: en['space.memberRemoveConfirm'].replace('{name}', 'Former observer') }, { timeout: 5000 }))
    expect(remove).not.toHaveBeenCalled()
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === observer.principalId)?.status).toBe('active')
    fireEvent.click(removal.getByRole('button', { name: en['member.remove'] }))
    await expect.poll(() => web.queryByRole('button', { name: memberActions }), { timeout: 5000 }).toBeNull()
    expect(remove).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: invited.id, principalId: observer.principalId })
    expect(host.space.snapshot(space.id).members.find(item => item.principalId === observer.principalId)?.status).toBe('removed')
  } finally {
    await host.dispose()
  }
}, 60_000)

test('previews a mounted image and saves an annotation on its retained revision', async ({ mock, start }) => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-mounted-preview-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const directory = join(root, 'evidence')
    await mkdir(directory)
    const title = 'specimen.png'
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'
    await writeFile(join(directory, title), Buffer.from(data, 'base64'))
    await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await host.ctx.plugin(WorkspaceRegistry)
    const workspace = await host.ctx.workspaceRegistry.create(directory, 'Lab evidence')
    const space = await host.space.createSpace('Specimen analysis')
    const controller = host.ctx.spaceController
    const { mount } = await controller.attachMount({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: 'Lab evidence' })
    const adopted = await controller.adopt({ spaceId: space.id, mountId: mount.id, relativePath: title, title, actorId: 'owner' })
    const addComment = vi.fn(host.api.addComment)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': { ok: true, value: { changed: 0 } },
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/addComment': whileOpen(addComment),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = await openSpaceTree(web)
    fireEvent.click(await within(sidebar).findByRole('button', { name: title }, { timeout: 5000 }))
    const image = await web.findByRole('img', { name: en['file.rect'] }, { timeout: 5000 })
    const src = `data:image/png;base64,${data}`
    expect(image.getAttribute('src')).toBe(src)
    const download = web.getByRole('link', { name: en['file.download'] })
    expect(download.getAttribute('href')).toBe(src)
    expect(download.getAttribute('download')).toBe(title)
    const body = within(document.body)
    fireEvent.click(web.getByRole('button', { name: en['editor.imageExpand'] }))
    const modal = within(await body.findByRole('dialog', { name: title }, { timeout: 5000 }))
    expect(modal.getByRole('img', { name: title }).getAttribute('src')).toBe(src)
    fireEvent.click(modal.getByRole('button', { name: en['confirm.cancel'] }))
    expect(body.queryByRole('dialog', { name: title })).toBeNull()

    const surface = image.parentElement
    if (surface === null) throw new Error('The mounted preview did not render a rectangle selection surface')
    Object.defineProperties(surface, {
      getBoundingClientRect: { value: () => new DOMRect(10, 20, 200, 100) },
      setPointerCapture: { value: vi.fn() },
      releasePointerCapture: { value: vi.fn() },
    })
    const pointer = (type: string, x: number, y: number): void => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      fireEvent(surface, event)
    }
    pointer('pointerdown', 30, 30)
    pointer('pointermove', 110, 70)
    pointer('pointerup', 110, 70)
    const comments = within(await web.findByRole('complementary', { name: en['comment.action'] }, { timeout: 5000 }))
    const note = 'The rectangle marks the retained specimen evidence.'
    fireEvent.change(comments.getByRole('textbox', { name: en['comment.placeholder'] }), { target: { value: note } })
    fireEvent.click(comments.getByRole('button', { name: en['comment.send'] }))
    expect(await comments.findByText(note, { exact: true }, { timeout: 5000 })).toBeDefined()
    const expected = { pageId: adopted.page.id, revisionId: adopted.revision.id, anchor: '10.0,10.0,40.0,40.0', anchorUnit: 'rect',
      body: note, authorId: 'owner' }
    expect(addComment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expected))
    expect(host.space.snapshot(space.id).comments).toContainEqual(expect.objectContaining(expected))
  } finally {
    await host.dispose()
  }
}, 60_000)

test('retries the folder catalog, mounts a saved workspace, and detaches its source', async ({ mock, start }) => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-mount-dialog-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const directory = join(root, 'source')
    await mkdir(directory)
    await writeFile(join(directory, 'notes.md'), '# Stored field notes\n')
    await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await host.ctx.plugin(WorkspaceRegistry)
    await host.ctx.plugin(DataFiles, new DataFiles.Config())
    const workspace = await host.ctx.workspaceRegistry.create(directory, 'Field notebook')
    const space = await host.space.createSpace('Attach evidence')
    const attach = vi.fn(host.api.attachMount)
    const detach = vi.fn(host.api.detachMount)
    const controller = host.ctx.spaceController
    const browse = vi.fn(async (request: Parameters<typeof controller.dataQuery>[0]) => ({
      ok: true as const, value: await controller.dataQuery(request),
    }))
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/attachMount': whileOpen(attach), 'space/detachMount': whileOpen(detach),
      'space/dataQuery': whileOpen(browse),
    } })
    mock.stream('workspace/follow', () => {})
    const sessionId = SessionId('fixture-mount-work-session')
    const earlier = 'Keep the previous Work conversation open.'
    retainedConversation(mock, sessionId, 'Retained Work conversation', earlier)
    mock.load({ unary: {
      'commands/list': { ok: true, value: [] }, 'skills/list': { ok: true, value: { skills: [] } },
    } })

    const client = await start()
    if (client.container === undefined) throw new Error('The Web shell did not mount')
    const web = within(client.container)
    const body = within(document.body)
    await act(async () => { client.ctx.uiWorkspace.openSession(sessionId) })
    expect(await web.findByText(earlier, {}, { timeout: 5000 })).toBeDefined()
    const sidebar = within(await openSpaceTree(web))
    const manage = async (): Promise<void> => {
      await chooseSpaceCommand(sidebar, web, en['project.attach'])
    }
    await manage()
    const dialog = within(await body.findByRole('dialog', { name: en['project.references'] }, { timeout: 5000 }))
    const alert = await dialog.findByRole('alert', {}, { timeout: 5000 })
    expect(alert.textContent).toContain(en['mount.unavailable'])
    expect(dialog.getByRole('button', { name: en['space.attachExistingFolder'] })).toHaveProperty('disabled', true)
    expect(attach).not.toHaveBeenCalled()

    const baseline: WorkspaceFollowFrame = { type: 'baseline', value: {
      items: [{ workspaceId: workspace.id, title: workspace.title, path: workspace.path,
        createdAt: workspace.createdAt, updatedAt: workspace.updatedAt, sessionIds: workspace.sessionIds }],
      archivedSessionIds: [], pinnedSessionIds: [],
    } }
    await expect.poll(() => mock.log.streams('workspace/follow').length, { timeout: 5000 }).toBeGreaterThan(0)
    mock.streams.push('workspace/follow', baseline)
    await expect.poll(() => client.ctx.workspaces.list.getSnapshot().phase, { timeout: 5000 }).toBe('ready')
    fireEvent.click(within(alert).getByRole('button', { name: en['editor.retry'] }))
    await expect.poll(() => dialog.queryByRole('alert'), { timeout: 5000 }).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: en['mount.existing'] }))
    fireEvent.click(await body.findByRole('menuitem', { name: `${workspace.title} · ${workspace.path}` }, { timeout: 5000 }))
    fireEvent.click(dialog.getByRole('button', { name: en['space.attachExistingFolder'] }))
    const detachName = `${en['mount.detach']} ${workspace.title}`
    expect(await dialog.findByRole('button', { name: detachName }, { timeout: 5000 })).toBeDefined()
    expect(dialog.getByText(workspace.path)).toBeDefined()
    const mount = host.space.snapshot(space.id).mounts.find(item => item.directoryWorkspaceId === workspace.id)
    if (mount === undefined) throw new Error('The attach did not create a mount')
    expect(mount).toMatchObject({ status: 'active', label: workspace.title })
    expect(attach).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, directoryWorkspaceId: workspace.id, label: workspace.title })

    fireEvent.click(dialog.getByRole('button', { name: en['confirm.cancel'] }))
    expect(browse).not.toHaveBeenCalled()

    await manage()
    const reopened = within(await body.findByRole('dialog', { name: en['project.references'] }, { timeout: 5000 }))
    fireEvent.click(reopened.getByRole('button', { name: detachName }))
    const confirmation = within(await body.findByRole('dialog',
      { name: en['space.detachConfirm'].replace('{name}', workspace.title) }, { timeout: 5000 }))
    expect(detach).not.toHaveBeenCalled()
    expect(host.space.snapshot(space.id).mounts.find(item => item.id === mount.id)?.status).toBe('active')
    fireEvent.click(confirmation.getByRole('button', { name: en['mount.detach'] }))
    await expect.poll(() => reopened.queryByRole('button', { name: detachName }), { timeout: 5000 }).toBeNull()
    expect(detach).toHaveBeenCalledExactlyOnceWith({ mountId: mount.id })
    expect(host.space.snapshot(space.id).mounts.find(item => item.id === mount.id)?.status).toBe('detached')
    expect(sidebar.queryByRole('treeitem', { name: workspace.title })).toBeNull()
  } finally {
    await host.dispose()
  }
}, 60_000)

test('limits Home tasks to five, then expands and sorts its independent query view', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Measurement planning')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: database } = await controller.createPage({ ...record, kind: 'organization', title: 'Retained measurements' })
    await controller.defineDatabase({ pageId: database.id, actorId: 'owner', properties: [{ name: 'Reading', type: 'number' }] })
    const { page: draft } = await controller.createPage({ ...record, kind: 'task', title: 'Measurement task 1' })
    for (let i = 2; i <= 7; i += 1) {
      const { page } = await controller.createPage({ ...record, kind: 'task', title: `Measurement task ${i}` })
      await controller.transitionTask({ pageId: page.id, status: 'queued', actorId: 'owner' })
    }
    await controller.createPage({ ...record, kind: 'content', title: 'Background notes' })
    const snapshot = host.space.snapshot(space.id)
    const tasks = snapshot.pages.filter(page => page.kind === 'task')
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt)
        || left.id.localeCompare(right.id))
    const visit = vi.fn(host.api.visitPage)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(visit),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    await chooseSpaceCommand(sidebar, web, en['task.overview'])
    const overview = within(await web.findByRole('region', { name: en['home.assigned'] }, { timeout: 5000 }))
    const query = within(overview.getByRole('region', { name: en['database.title'] }))
    const names = () => query.getAllByRole('button', { name: /^Measurement task [1-7]$/u }).map(item => item.getAttribute('aria-label'))
    const count = (value: number) => en['db.rows'].replace('{count}', String(value))
    expect(query.getByRole('tab', { name: en['view.table'], selected: true })).toBeDefined()
    expect(query.queryByRole('tab', { name: en['view.form'] })).toBeNull()
    expect(query.queryByRole('button', { name: 'Background notes' })).toBeNull()
    expect(query.getByText(count(5))).toBeDefined()
    expect(names()).toEqual(tasks.slice(0, 5).map(task => task.title))

    fireEvent.click(overview.getByRole('button', { name: en['task.showMore'].replace('{count}', '2') }))
    expect(query.getByText(count(7))).toBeDefined()
    expect(names()).toEqual(tasks.map(task => task.title))
    const sort = en['database.sort']
    fireEvent.click(query.getByRole('button', { name: sort }))
    fireEvent.click(menus.getAllByRole('button', { name: sort }).at(-1)!)
    fireEvent.click(await menus.findByRole('menuitem', { name: en['database.status'] }, { timeout: 5000 }))
    const sorted = [draft.title, ...tasks.filter(task => task.id !== draft.id).map(task => task.title)]
    expect(names()).toEqual(sorted)

    fireEvent.click(query.getByRole('tab', { name: en['view.list'] }))
    expect(query.getByRole('tab', { name: en['view.list'], selected: true })).toBeDefined()
    expect(query.queryByRole('table')).toBeNull()
    expect(names()).toEqual(sorted)
    fireEvent.click(query.getByRole('button', { name: draft.title }))
    const details = within(overview.getByRole('region', { name: en['home.taskInstructions'] }))
    expect(details.getByRole('heading', { name: draft.title })).toBeDefined()

    fireEvent.click(overview.getByRole('button', { name: en['task.showLess'] }))
    expect(query.getByText(count(5))).toBeDefined()
    expect(query.getByRole('tab', { name: en['view.list'], selected: true })).toBeDefined()
    expect(names()).toEqual(sorted.slice(0, 5))
    expect(host.space.snapshot(space.id).views).toEqual(snapshot.views)
    expect(mock.log.requests('space/saveView')).toEqual([])

    fireEvent.click(details.getByRole('button', { name: en['home.openRecord'] }))
    await expect.poll(() => visit.mock.calls, { timeout: 5000 }).toEqual([[{ pageId: draft.id, principalId: 'owner' }]])
    await expect.poll(() => host.space.snapshot(space.id).recentVisits?.[0]?.pageId, { timeout: 5000 }).toBe(draft.id)
  } finally {
    await host.dispose()
  }
}, 60_000)

test('selects the implicit Table for a database page without saved views', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Measurement reports')
    const controller = host.ctx.spaceController
    const { page: database } = await controller.createPage({ spaceId: space.id, actorId: 'owner',
      kind: 'organization', title: 'Sample registry', bodyKind: 'prose', mediaType: 'text/plain' })
    const { view } = await controller.defineDatabase({ pageId: database.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }] })
    const { page: withoutViews } = await controller.createPage({ spaceId: space.id, actorId: 'owner',
      kind: 'organization', organizationRole: 'database', title: 'Imported registry', bodyKind: 'prose', mediaType: 'text/plain' })
    expect(withoutViews.organizationRole).toBe('database')
    const views = () => host.space.snapshot(space.id).views
    expect(views()).toEqual([view])
    const save = vi.fn(host.api.saveView)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/saveView': whileOpen(save),
    } })

    const { container, ctx } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = within(await openSpaceTree(web))
    const hooks = ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.().hooks
    if (typeof hooks !== 'object' || hooks === null || !('space' in hooks)) throw new Error('The Space snapshot hook was unavailable')
    const state = hooks.space
    if (typeof state !== 'object' || state === null || !('getSnapshot' in state) || typeof state.getSnapshot !== 'function') {
      throw new Error('The Space slot did not expose a snapshot')
    }
    fireEvent.click(await sidebar.findByRole('button', { name: database.title }, { timeout: 5000 }))
    fireEvent.click(await web.findByRole('tab', { name: view.name }, { timeout: 5000 }))
    expect(state.getSnapshot()).toMatchObject({ pageId: database.id, selectedViewId: view.id })
    fireEvent.click(await sidebar.findByRole('button', { name: withoutViews.title }, { timeout: 5000 }))
    const table = within(await web.findByRole('region', { name: en['database.title'] }, { timeout: 5000 }))
    const implicit = { name: en['view.table'], selected: true }
    const tab = await table.findByRole('tab', implicit, { timeout: 5000 })
    expect(state.getSnapshot()).toMatchObject({ pageId: withoutViews.id, selectedViewId: view.id })
    fireEvent.click(tab)
    expect(state.getSnapshot()).toMatchObject({ pageId: withoutViews.id, selectedViewId: null })
    expect(table.getByRole('tab', implicit)).toBeDefined()
    expect(table.getAllByRole('tab')).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
    expect(views()).toEqual([view])
  } finally {
    await host.dispose()
  }
}, 60_000)

test('restores a conflicting row title before opening its assigned work composer', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Instrument review')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: database } = await controller.createPage({ ...record, kind: 'organization', title: 'Review queue' })
    const { view } = await controller.defineDatabase({ pageId: database.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }] })
    const { sortDirection, ...configuration } = view
    await controller.saveView({ ...configuration, viewId: view.id, actorId: 'owner', showAssignee: true,
      ...(sortDirection === undefined ? {} : { sortDirection }) })
    const { page: row } = await controller.createPage({ ...record, parentId: database.id, kind: 'task', title: 'Inspect the reading' })
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Fixture reviewer', duty: 'Review readings',
      instructions: '', modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const update = vi.fn(host.api.updatePage)
    const loadSessions = vi.fn((_request: Parameters<typeof controller.taskSessions>[0]) => ({
      ok: true as const, value: { sessions: [] },
    }))
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/updatePage': whileOpen(update), 'space/taskSessions': loadSessions,
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    fireEvent.click(await sidebar.findByRole('button', { name: database.title }, { timeout: 5000 }))
    const table = within(await web.findByRole('region', { name: en['database.title'] }, { timeout: 5000 }))
    const run = table.getByRole('button', { name: en['record.execute'] })
    expect(run).toHaveProperty('disabled', true)
    const assignee = table.getByRole('button', { name: en['task.assignee'] })
    fireEvent.click(assignee)
    fireEvent.click(await menus.findByRole('menuitem', { name: agent.name }, { timeout: 5000 }))
    await expect.poll(() => table.queryByRole('button', { name: en['task.assignee'] })?.textContent, { timeout: 5000 }).toContain(agent.name)
    await expect.poll(() => run.hasAttribute('disabled'), { timeout: 5000 }).toBe(false)
    expect(host.space.getPage(row.id)?.assigneeAgentId).toBe(agent.id)

    const title = (name: string) => ({ name: en['db.renameRow'].replace('{title}', name) })
    const original = table.getByRole('textbox', title(row.title))
    fireEvent.focus(original)
    fireEvent.change(original, { target: { value: 'Local title draft' } })
    const currentTitle = 'Inspect the latest reading'
    const current = host.space.getPage(row.id)
    if (current === undefined) throw new Error('The assigned row was unavailable')
    const changes = vi.fn<(event: { spaceId: string; reason: string }) => void>()
    const stop = host.ctx.on('space/changed', (event) => {
      if (event.spaceId === space.id && event.reason === 'page-updated') changes(event)
    })
    await controller.updatePage({ pageId: row.id, title: currentTitle, actorId: 'owner', expectedHeadId: current.headRevisionId }).finally(stop)
    fireEvent.blur(original)
    const restore = await table.findByRole('button', { name: en['editor.restoreServer'] }, { timeout: 5000 })
    expect(original).toHaveProperty('value', 'Local title draft')
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ pageId: row.id, title: 'Local title draft', expectedTitle: row.title }))
    fireEvent.click(run)
    expect((await table.findByRole('status', {}, { timeout: 5000 })).textContent).toBe(en['record.unsaved'])
    expect(menus.queryByRole('dialog', { name: en['execution.compose'] })).toBeNull()

    const changed = changes.mock.calls[0]?.[0]
    if (changed === undefined) throw new Error('The saved title did not emit a change')
    mock.streams.push('$events', { type: 'emit', event: 'space/changed', args: [changed] })
    const refreshed = await table.findByRole('textbox', title(currentTitle), { timeout: 5000 })
    expect(refreshed).toHaveProperty('value', 'Local title draft')
    fireEvent.click(restore)
    expect(refreshed).toHaveProperty('value', currentTitle)
    expect(table.queryByRole('button', { name: en['editor.restoreServer'] })).toBeNull()
    expect(update).toHaveBeenCalledTimes(2)
    fireEvent.click(run)
    const composer = within(await menus.findByRole('dialog', { name: en['execution.compose'] }, { timeout: 5000 }))
    expect(composer.getByLabelText(en['execution.instruction'])).toBeDefined()
    await expect.poll(() => loadSessions.mock.calls, { timeout: 5000 })
      .toEqual([[{ agentId: agent.id, actorId: 'owner', forExecution: true }]])
    expect(mock.log.requests('space/prepareRecordRun')).toEqual([])
    expect(host.space.snapshot(space.id).runs).toEqual([])
  } finally {
    await host.dispose()
  }
}, 60_000)

test('restores the latest stored cell after returning to a conflicting draft', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Shared measurements')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: database } = await controller.createPage({ ...record, kind: 'organization', title: 'Measurement catalog' })
    const { page: notes } = await controller.createPage({ ...record, kind: 'content', title: 'Method notes',
      text: 'The team calibrates the meter before taking a reading.' })
    const definition = await controller.defineDatabase({ pageId: database.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }] })
    const reading = definition.database.properties[0]
    if (reading === undefined) throw new Error('The database did not retain the reading column')
    const { page: row } = await controller.submitForm({ actorId: 'owner', databasePageId: database.id,
      title: 'Monday reading', values: [{ propertyId: reading.id, text: '4' }] })
    const setProperty = vi.fn(host.api.setProperty)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/setProperty': whileOpen(setProperty),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = within(await openSpaceTree(web))
    const catalog = await sidebar.findByRole('button', { name: database.title }, { timeout: 5000 })
    const input = { name: reading.name }
    fireEvent.click(catalog)
    const original = await web.findByRole('spinbutton', input, { timeout: 5000 })
    expect(original).toHaveProperty('value', '4')
    fireEvent.focus(original)
    fireEvent.change(original, { target: { value: '7' } })
    const property = { pageId: row.id, propertyId: reading.id, actorId: 'owner' }
    await controller.setProperty({ ...property, text: '9', expectedText: '4' })
    fireEvent.blur(original)
    await web.findByText('property value changed; refresh before saving', {}, { timeout: 5000 })
    await expect.poll(() => original.getAttribute('aria-invalid'), { timeout: 5000 }).toBe('true')
    const stored = () => host.space.snapshot(space.id).propertyValues.find(value =>
      value.pageId === row.id && value.propertyId === reading.id)?.text
    expect(stored()).toBe('9')

    fireEvent.click(sidebar.getByRole('button', { name: notes.title }))
    await web.findByText('The team calibrates the meter before taking a reading.', {}, { timeout: 5000 })
    expect(web.queryByRole('spinbutton', input)).toBeNull()
    fireEvent.click(catalog)
    const reopened = await web.findByRole('spinbutton', input, { timeout: 5000 })
    if (!(reopened instanceof HTMLInputElement)) throw new Error('The restored cell did not render a number input')
    expect(reopened).not.toBe(original)
    expect(reopened).toHaveProperty('value', '7')
    expect(reopened.getAttribute('aria-invalid')).toBe('true')
    fireEvent.click(web.getByRole('button', { name: en['editor.restoreServer'] }))
    await expect.poll(() => reopened.getAttribute('aria-invalid'), { timeout: 5000 }).toBe('false')
    await expect.poll(() => reopened.value, { timeout: 5000 }).toBe('9')
    expect(web.queryByRole('button', { name: en['editor.restoreServer'] })).toBeNull()
    expect(setProperty).toHaveBeenCalledExactlyOnceWith({ ...property, text: '7', expectedText: '4', previewId: null })

    fireEvent.focus(reopened)
    fireEvent.change(reopened, { target: { value: '11' } })
    fireEvent.blur(reopened)
    await expect.poll(stored, { timeout: 5000 }).toBe('11')
    await expect.poll(() => reopened.hasAttribute('disabled'), { timeout: 5000 }).toBe(false)
    expect(setProperty).toHaveBeenLastCalledWith({ ...property, text: '11', expectedText: '9', previewId: null })
  } finally {
    await host.dispose()
  }
}, 60_000)

test('saves title metadata and confirms column removal after a stale schema', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Observation catalog')
    const controller = host.ctx.spaceController
    const { page } = await controller.createPage({
      spaceId: space.id, actorId: 'owner', kind: 'organization', title: 'Lab readings', bodyKind: 'prose', mediaType: 'text/plain',
    })
    const { database, view } = await controller.defineDatabase({ pageId: page.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }, { name: 'Notes', type: 'text' }] })
    const [reading, notes] = database.properties
    if (reading === undefined || notes === undefined) throw new Error('The database did not retain its two properties')
    await controller.saveView({
      viewId: view.id, actorId: 'owner', spaceId: space.id, databasePageId: page.id, name: 'Observations', kind: 'table',
      filterPropertyId: null, filterEquals: null, sortPropertyId: reading.id, groupPropertyId: null,
    })
    const values = [{ propertyId: reading.id, text: '24' }, { propertyId: notes.id, text: 'Meter calibrated' }]
    await controller.submitForm({ actorId: 'owner', databasePageId: page.id, title: 'Monday reading', values })
    const snapshot = () => host.space.snapshot(space.id)
    const remove = vi.fn(host.api.removePropertyDefinition)
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/savePropertyDefinition': whileOpen(host.api.savePropertyDefinition),
      'space/removePropertyDefinition': whileOpen(remove), 'space/saveView': whileOpen(host.api.saveView),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const menus = within(document.body)
    const sidebar = within(await openSpaceTree(web))
    fireEvent.click(await sidebar.findByRole('button', { name: page.title }, { timeout: 5000 }))
    const table = within(await web.findByRole('region', { name: en['database.title'] }, { timeout: 5000 }))
    const columnActions = (name: string) => en['property.actions'].replace('{name}', name)
    fireEvent.click(table.getByRole('button', { name: en['title.placeholder'] }))
    const titleName = menus.getByRole('textbox', { name: en['db.columnName'] })
    const titleForm = titleName.closest('form')
    if (titleForm === null) throw new Error('The title editor did not render a form')
    const titleEditor = within(titleForm)
    fireEvent.change(titleName, { target: { value: 'Observation' } })
    fireEvent.click(titleEditor.getByRole('button', { name: en['page.icon'] }))
    fireEvent.click(titleEditor.getByRole('button', { name: en['icon.named'].replace('{name}', 'Clock') }))
    fireEvent.click(titleEditor.getByRole('button', { name: en['body.save'] }))
    await table.findByRole('columnheader', { name: 'Observation' }, { timeout: 5000 })
    const titleMetadata = { titleName: 'Observation', titleIcon: 'icon:IconClockOutlineRegular' }
    expect(snapshot().views.find(item => item.id === view.id)).toMatchObject({ ...titleMetadata, sortPropertyId: reading.id })

    fireEvent.click(table.getByRole('button', { name: columnActions(reading.name) }))
    const committedChange = vi.fn<(event: { spaceId: string; reason: string }) => void>()
    const stop = host.ctx.on('space/changed', (event) => {
      if (event.spaceId === space.id && event.reason === 'property-definition') committedChange(event)
    })
    const rename = await controller.savePropertyDefinition({
      pageId: page.id, scope: 'database', actorId: 'owner', expectedRevision: database.revision,
      propertyId: reading.id, name: 'Calibrated reading', type: 'number',
    }).finally(stop)
    expect(rename).toMatchObject({ revision: database.revision + 1, previewId: null })
    await controller.updateSettings({
      spaceId: space.id, expectedRevision: space.settings.revision, confirm: { ...space.settings.confirm, edit: 'confirm' },
    })
    const current = snapshot()
    const dialog = { name: en['confirm.title'] }
    const removeRequest = { pageId: page.id, scope: 'database', actorId: 'owner', propertyId: reading.id }
    fireEvent.click(menus.getByRole('button', { name: en['property.remove'] }))
    await menus.findByText(en['editor.saveFailed'], {}, { timeout: 5000 })
    expect(web.getByText('property definitions changed; refresh before deleting')).toBeDefined()
    expect(remove).toHaveBeenCalledExactlyOnceWith({ ...removeRequest, expectedRevision: database.revision, previewId: null })
    expect(menus.queryByRole('dialog', dialog)).toBeNull()
    expect(snapshot().previews).toEqual(current.previews)
    expect(snapshot().propertyValues).toEqual(current.propertyValues)

    const changed = committedChange.mock.calls[0]?.[0]
    if (changed === undefined) throw new Error('The committed schema change did not emit an invalidation')
    mock.streams.push('$events', { type: 'emit', event: 'space/changed', args: [changed] })
    fireEvent.click(await table.findByRole('button', { name: columnActions('Calibrated reading') }, { timeout: 5000 }))
    fireEvent.click(menus.getByRole('button', { name: en['property.remove'] }))
    const confirm = within(await menus.findByRole('dialog', dialog, { timeout: 5000 }))
    expect(confirm.getByText(en['confirm.edit'])).toBeDefined()
    const preview = snapshot().previews.find(item => item.pageId === page.id && item.op === 'edit' && item.status === 'open')
    if (preview === undefined) throw new Error('Removal did not retain an open edit preview')
    expect(snapshot().databases).toEqual(current.databases)
    expect(snapshot().propertyValues).toEqual(current.propertyValues)

    fireEvent.click(confirm.getByRole('button', { name: en['confirm.apply'] }))
    await expect.poll(() => table.queryByRole('button', { name: columnActions('Calibrated reading') }), { timeout: 5000 }).toBeNull()
    expect(table.getByRole('cell', { name: 'Meter calibrated' })).toBeDefined()
    expect(menus.queryByRole('dialog', dialog)).toBeNull()
    expect(remove.mock.calls.slice(1)).toEqual([
      [{ ...removeRequest, expectedRevision: rename.revision, previewId: null }],
      [{ ...removeRequest, expectedRevision: rename.revision, previewId: preview.id }],
    ])
    const committed = snapshot()
    expect(committed.previews.find(item => item.id === preview.id)?.status).toBe('consumed')
    expect(committed.databases.find(item => item.pageId === page.id)?.properties).toEqual([notes])
    expect(committed.propertyValues).toEqual(current.propertyValues.filter(item => item.propertyId === notes.id))
    expect(committed.views.find(item => item.id === view.id)).toMatchObject({ ...titleMetadata, sortPropertyId: null })
  } finally {
    await host.dispose()
  }
}, 60_000)

test('retries Space Session bindings from the Workspace sidebar', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  mock.unary('space/listSpaces', { ok: true, value: { spaces: [] } })
  const message = 'Space Session bindings are temporarily unavailable'
  const recover = Promise.withResolvers<undefined>()
  let retrying = false
  let closing = false
  const bindings = vi.fn(async (request: Parameters<typeof host.api.bindings>[0]) => {
    if (closing || !retrying) return { ok: false, error: new RemoteError('gateway/internal', message, {}) }
    await recover.promise
    return host.api.bindings(request)
  })
  mock.unary('space/bindings', bindings)

  try {
    const { container, ctx } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const error = await web.findByText(message, {}, { timeout: 5000 })
    const alert = error.closest('[role="alert"]')
    if (!(alert instanceof HTMLElement)) throw new Error('Workspace hierarchy failure did not render an alert')
    bindings.mockClear()
    retrying = true
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await expect.poll(() => bindings.mock.calls, { timeout: 5000 }).toEqual([[{ actorId: 'owner' }]])
    expect(ctx.uiWorkspace.sessionHierarchy.getSnapshot()).toMatchObject({ pending: true, error: null })
    await act(async () => { recover.resolve(undefined) })
    await expect.poll(() => ctx.uiWorkspace.sessionHierarchy.getSnapshot()).toMatchObject({ pending: false, error: null })
    expect(web.queryByText(message)).toBeNull()
  } finally {
    closing = true
    await act(async () => {
      recover.resolve(undefined)
      await Promise.allSettled(bindings.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []))
    })
  }
}, 60_000)

function retainedConversation(mock: ClientTestFixtures['mock'], sessionId: SessionId, title: string, earlier: string): void {
  const session = Session.create(sessionId)
  const events = [
    session.append('turn/start', { turn: 1 }),
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: earlier }], source: { kind: 'user' },
    }), { surfaceOp: 'append' }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const cursor = events.at(-1)?.seq ?? -1
  const records = events.map((event) => {
    const wire: unknown = event
    assertSessionWireEvent(wire)
    return { type: 'event' as const, event: wire }
  })
  const frame: SessionFollowFrame = {
    type: 'snapshot', header: session.header, cursor, records,
    hasMore: false, projections: { asOfSeq: cursor, values: { title } }, assistantStream: { revision: 0 },
  }
  mock.stream('session/follow', (_args, stream) => { stream.push(frame) })
  mock.stream('job/list', (_args, stream) => { stream.push({ type: 'rows', jobs: [] }) })
  mock.load({ unary: {
    'session/list': { ok: true, value: { items: [{
      sessionId, agentAvailable: true, updatedAt: session.header.createdAt, running: false, blank: false,
      projections: { kind: 'sequenced', asOfSeq: cursor, values: { title } },
    }] } },
    'schedule/list': { ok: true, value: [] }, 'schedule/catalog': { ok: true, value: [] },
  } })
}

function installRangeGeometry(): void {
  const geometry = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
  onTestFinished(() => {
    if (geometry === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    else Object.defineProperty(Range.prototype, 'getBoundingClientRect', geometry)
  })
}

test('opens a new Workspace conversation through the Space panel action', async ({ mock, start }) => {
  await evidenceLibrary(mock)
  const selectionKey = 'dsh.sessions.current'
  const previousSelection = localStorage.getItem(selectionKey)
  onTestFinished(() => {
    if (previousSelection === null) localStorage.removeItem(selectionKey)
    else localStorage.setItem(selectionKey, previousSelection)
  })
  const workspaceId = WorkspaceId('fixture-conversation-workspace')
  const currentId = SessionId('fixture-current-conversation')
  const workspacePath = '/work/field-notebook'
  const instant = '2026-11-09T12:00:00.000Z'
  const sessionId = SessionId('fixture-fresh-conversation')
  const sessions = new Map([currentId, sessionId].map(id => [id, Session.create(id)]))
  const create = vi.fn((_request: SessionCreateRequest) => ({ ok: true as const, value: { sessionId } }))
  mock.unary('session/create', create)
  mock.stream('session/follow', ([request], stream) => {
    const { address } = request as SessionFollowRequest
    const session = address.kind === 'session' ? sessions.get(address.sessionId) : undefined
    if (session === undefined) throw new Error('The Client followed an unexpected Session')
    const frame: SessionFollowFrame = { type: 'snapshot', header: session.header, cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: {} }, assistantStream: { revision: 0 } }
    stream.push(frame)
  })
  mock.stream('job/list', (_args, stream) => { stream.push({ type: 'rows', jobs: [] }) })
  mock.load({ unary: {
    'session/list': { ok: true, value: { items: [{
      sessionId: currentId, cwd: workspacePath, agentAvailable: true, updatedAt: Date.parse(instant), running: false, blank: true,
      projections: { kind: 'sequenced', asOfSeq: -1, values: {} },
    }] } },
    'commands/list': { ok: true, value: [] }, 'skills/list': { ok: true, value: { skills: [] } },
  } })

  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const { ctx } = client
  const web = within(client.container)
  await expect.poll(() => ctx.sessions.list.getSnapshot().ids, { timeout: 5000 }).toEqual([currentId])
  await act(async () => { ctx.uiWorkspace.openSession(currentId) })
  await expect.poll(() => ctx.sessions.retainInfo(currentId).getSnapshot().retainedBy.mainView, { timeout: 5000 }).toBe(1)
  const sidebar = within(await openSpaceTree(web))
  await openLanding(sidebar, web)
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('spaces')

  const added: WorkspaceFollowFrame = { type: 'upsert', workspace: {
    workspaceId, title: 'Field notebook', path: workspacePath, createdAt: instant, updatedAt: instant, sessionIds: [currentId],
  } }
  mock.streams.push('workspace/follow', added)
  await expect.poll(() => ctx.workspaces.list.getSnapshot().items.map(item => item.workspaceId), { timeout: 5000 }).toEqual([workspaceId])
  expect(create).not.toHaveBeenCalled()

  const panel = ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const startChat = panel?.startChat
  if (typeof startChat !== 'function') throw new Error('The Space panel did not inject its new-conversation action')
  await act(async () => { startChat() })
  await expect.poll(() => ctx.layout.panelInfo.getSnapshot().activePanelId, { timeout: 5000 }).toBeNull()
  await expect.poll(() => ctx.sessions.list.getSnapshot().byId[sessionId], { timeout: 5000 })
    .toMatchObject({ blank: true, retainedBy: { mainView: 1 } })
  await expect.poll(() => ctx.sessions.binding(sessionId)?.session.getSnapshot().openState, { timeout: 5000 }).toBe('open')
  const binding = ctx.sessions.binding(sessionId)
  if (binding === undefined) throw new Error('The new Workspace conversation did not open')
  expect(ctx.conversation.input.for(binding.ctx).state.getSnapshot()).toMatchObject({ phase: 'plain', draft: '' })
  expect(create).toHaveBeenCalledExactlyOnceWith({ workspaceId })
  expect(ctx.sessions.retainInfo(currentId).getSnapshot().retainedBy.mainView ?? 0).toBe(0)
  expect(mock.log.requests('session/prompt')).toEqual([])
  expect(mock.log.requests('teams/sendMessage')).toEqual([])
}, 60_000)

test('sends an ordinary Work prompt and opens its assistant without a Space', async ({ mock, start }) => {
  const sessionId = SessionId('fixture-work-session')
  const earlier = 'Record the field readings.'
  retainedConversation(mock, sessionId, 'Work without a Space', earlier)
  const message = 'Review the ordinary Work draft.'
  const unavailable = 'The Work Agent is busy.'
  const prompt = vi.fn((_request: SessionPromptRequest) => ({
    ok: false, error: new RemoteError('session/agent-busy', unavailable, { reason: 'busy' }),
  }))
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [] } },
    'space/bindings': { ok: true, value: { bindings: [], managedSessionIds: [], executionSessionIds: [] } },
    'commands/list': { ok: true, value: [] }, 'skills/list': { ok: true, value: { skills: [] } },
    'session/prompt': prompt,
  } })
  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const web = within(client.container)
  await act(async () => { client.ctx.uiWorkspace.openSession(sessionId) })
  expect(await web.findByText(earlier, {}, { timeout: 5000 })).toBeDefined()
  await expect.poll(() => client.ctx.sessions.binding(sessionId)?.session.getSnapshot().openState).toBe('open')
  const binding = client.ctx.sessions.binding(sessionId)
  if (binding === undefined) throw new Error('The selected Work Session did not open')
  const input = client.ctx.conversation.input.for(binding.ctx)
  installRangeGeometry()
  await act(async () => { input.setDraft(message) })
  fireEvent.click(await web.findByRole('button', { name: 'Send message' }, { timeout: 5000 }))
  await expect.poll(() => prompt.mock.calls, { timeout: 5000 }).toEqual([[expect.objectContaining({
    sessionId, mode: 'queue', content: [{ type: 'text', text: message }],
  })]])
  await expect.poll(() => input.state.getSnapshot(), { timeout: 5000 }).toMatchObject({ phase: 'plain', draft: message })
  await act(async () => { await client.ctx.sidebarRight.openAssistant(sessionId) })
  expect(await web.findByRole('button', { name: 'Choose an existing conversation' }, { timeout: 5000 })).toBeDefined()
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
  expect(web.queryByLabelText(en['workbench.scope'])).toBeNull()
  expect(prompt).toHaveBeenCalledOnce()
  expect(mock.log.requests('space/selectConversationContext')).toEqual([])
  expect(mock.log.requests('teams/sendMessage')).toEqual([])
}, 60_000)

test('adds context once and reopens the retained assistant from Teams', async ({ mock, start }) => {
  const consoleError = vi.spyOn(console, 'error')
  onTestFinished(() => { consoleError.mockRestore() })
  const { host, space, target } = await evidenceLibrary(mock)
  const other = await host.space.createSpace('Separate Workspace')
  const project = await host.space.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'assistant-project',
    action: 'create', project: { title: 'Measurement audit' } })
  const sessionId = SessionId('fixture-assistant-session')
  retainedConversation(mock, sessionId, 'Field measurement discussion', 'Check the earlier measurements.')
  const plan = { definitionId: '@moonweaveai/dsh-plan-mode', name: 'plan', description: 'Enter or leave plan mode',
    input: { hint: '[off|message]', attachments: true } }
  const completed = { ok: true, value: { commandId: 'fixture-plan-off', result: { kind: 'success', text: 'Plan mode off.' } } } as const
  const command = Promise.withResolvers<typeof completed>()
  const execute = vi.fn((_id: SessionId, _line: string, _attachments: readonly unknown[]) => command.promise)
  mock.load({ unary: {
    'commands/list': { ok: true, value: [plan] }, 'skills/list': { ok: true, value: { skills: [] } },
    'commands/execute': execute,
  } })
  const location = { spaceId: space.id, projectId: null, pageId: target.page.id }
  const select = vi.fn((request: Parameters<typeof host.ctx.spaceController.selectConversationContext>[0]) => ({
    ok: true, value: { spaceId: request.spaceId, projectId: request.projectId, pageId: request.pageId },
  }))
  const { teamController, spaceController } = host.ctx
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space, other] } },
    'space/selectConversationContext': select,
    'teams/overview': (request: Parameters<typeof teamController.overview>[0]) => ({
      ok: true, value: teamController.overview(request),
    }),
    'space/nativeProjectState': { ok: true, value: { automatic: null, reviewerIds: [], deliveryIds: [], items: [] } },
    'space/verificationTargets': (request: Parameters<typeof spaceController.verificationTargets>[0]) => ({
      ok: true, value: spaceController.verificationTargets(request),
    }),
  } })

  const client = await start()
  if (client.container === undefined) throw new Error('The Web shell did not mount')
  const web = within(client.container)
  const sidebar = await openSpaceTree(web)
  fireEvent.click(await within(sidebar).findByRole('button', { name: target.page.title }, { timeout: 5000 }))
  expect(await web.findByText('The field readings are retained.', {}, { timeout: 5000 })).toBeDefined()

  await act(async () => { await client.ctx.sidebarRight.openAssistant(sessionId) })
  expect(select).toHaveBeenCalledExactlyOnceWith({ ...location, sessionId })
  const dock = await web.findByLabelText(en['workbench.scope'], {}, { timeout: 5000 })
  const add = within(dock).getByRole('button', { name: en['workbench.addContext'] })
  const binding = client.ctx.sessions.binding(sessionId)
  if (binding === undefined) throw new Error('The mounted assistant did not retain its Session')
  await expect.poll(() => binding.session.getSnapshot().openState, { timeout: 5000 }).toBe('open')
  const input = client.ctx.conversation.input.for(binding.ctx)
  installRangeGeometry()
  try {
    await act(async () => { input.setDraft('/plan off') })
    fireEvent.click(await web.findByRole('button', { name: 'Send message' }, { timeout: 5000 }))
    await expect.poll(() => execute.mock.calls, { timeout: 5000 }).toEqual([[sessionId, '/plan off', []]])
    const busy = input.state.getSnapshot()
    expect(busy.phase).toBe('submitting')
    fireEvent.click(add)
    expect(within(dock).getByRole('alert').textContent).toBe(en['workbench.contextBusy'])
    expect(input.state.getSnapshot()).toEqual(busy)
  } finally {
    await act(async () => {
      command.resolve(completed)
      await command.promise
    })
  }
  await expect.poll(() => input.state.getSnapshot(), { timeout: 5000 }).toMatchObject({ phase: 'plain', draft: '' })
  await act(async () => { input.setDraft('Review this evidence ') })
  const reference = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: target.page.id })
  fireEvent.click(add)
  const draft = input.state.getSnapshot()
  expect(draft).toMatchObject({ phase: 'plain', occurrences: [
    expect.objectContaining({ source: 'workspace-content', ref: reference, label: target.page.title }),
  ] })
  expect(draft.draft).toContain('Review this evidence')
  fireEvent.click(add)
  expect(input.state.getSnapshot()).toEqual(draft)
  fireEvent.click(within(dock).getByRole('button', { name: en['reference.close'] }))
  expect(web.queryByLabelText(en['workbench.scope'])).toBeNull()
  expect(input.state.getSnapshot()).toEqual(draft)
  fireEvent.click(await web.findByRole('button', { name: en['teams.panel'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('tab', { name: en['workbench.projects'] }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: /^Measurement audit/u }, { timeout: 5000 }))
  fireEvent.click(await web.findByRole('button', { name: en['work.page.more'] }, { timeout: 5000 }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: en['workbench.projectSettings'] }, { timeout: 5000 }))
  const settings = await within(document.body).findByRole('dialog', { name: en['workbench.projectSettings'] }, { timeout: 5000 })
  fireEvent.click(within(settings).getByRole('button', { name: en['workbench.openAI'] }))
  await expect.poll(() => within(document.body).queryByRole('dialog', { name: en['workbench.projectSettings'] })).toBeNull()
  const projectLocation = { spaceId: space.id, projectId: project.projectId, pageId: project.projectId, sessionId }
  await expect.poll(() => select.mock.calls.at(-1)?.[0], { timeout: 5000 }).toEqual(projectLocation)
  await expect.poll(() => web.queryAllByLabelText(en['workbench.scope'])
    .find(item => within(item).queryByRole('button', { name: en['workbench.addContext'] }) !== null)
    ?.textContent, { timeout: 5000 }).toContain('Measurement audit')
  expect(input.state.getSnapshot()).toEqual(draft)

  const entry = client.ctx.slots.entries('conversation.input.dock').find(item => item.options.id === 'team-context')
  const inject = entry?.inject as ((id: SessionId) => Record<string, unknown>) | undefined
  const addContext = inject?.(sessionId).addContext
  if (typeof addContext !== 'function') throw new Error('The team dock did not inject draft insertion')
  const stale: TeamCollaborationContext = { spaceId: space.id, actorId: 'owner', pageId: project.projectId,
    title: 'Measurement audit', type: 'project', mode: 'follow' }
  const released = vi.spyOn(client.ctx.sessions, 'binding').mockReturnValueOnce(undefined)
  expect(addContext(stale)).toBe(false)
  expect(released).toHaveBeenCalledExactlyOnceWith(sessionId)
  expect(input.state.getSnapshot()).toEqual(draft)
  fireEvent.click(web.getByRole('button', { name: en['space.switcher'] }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: other.title }, { timeout: 5000 }))
  await expect.poll(() => web.queryByLabelText(en['workbench.scope']), { timeout: 5000 }).toBeNull()
  expect(client.ctx.sessions.binding(sessionId)).toBe(binding)
  expect(addContext(stale)).toBe(false)
  expect(input.state.getSnapshot()).toEqual(draft)
  expect(mock.log.requests('session/create')).toEqual([])
  expect(mock.log.requests('session/prompt')).toEqual([])
  expect(consoleError).not.toHaveBeenCalled()
}, 60_000)

test('previews a database card beside its database with a shell path, saving and withdrawing it', async ({ mock, start }) => {
  const host = await guardedHost()
  const { whileOpen } = host
  try {
    const space = await host.space.createSpace('Sample intake')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: database } = await controller.createPage({ ...record, kind: 'organization', title: 'Sample registry' })
    await controller.defineDatabase({ pageId: database.id, actorId: 'owner', properties: [{ name: 'Reading', type: 'text' }] })
    const { page: card } = await controller.createPage({ ...record, kind: 'content', title: 'First sample', parentId: database.id })
    mock.load({ unary: {
      'space/listSpaces': whileOpen(host.api.listSpaces), 'space/watchMount': whileOpen(host.api.watchMount),
      'space/snapshot': whileOpen(host.api.snapshot), 'space/bindings': whileOpen(host.api.bindings),
      'space/readBody': whileOpen(host.api.readBody), 'space/visitPage': whileOpen(host.api.visitPage),
      'space/cite': whileOpen(host.api.cite), 'space/setCursor': whileOpen(host.api.setCursor),
      'space/updatePage': whileOpen(host.api.updatePage), 'space/trashPage': whileOpen(host.api.trashPage),
    } })

    const { container } = await start()
    if (container === undefined) throw new Error('The Web shell did not mount')
    const web = within(container)
    const sidebar = within(await openSpaceTree(web))
    fireEvent.click(await sidebar.findByRole('button', { name: database.title }, { timeout: 5000 }))
    const path = () => web.queryAllByRole('navigation', { name: 'Breadcrumb' }).map(item => item.textContent).join(' ')
    await expect.poll(path, { timeout: 5000 }).toContain('Sample registry')
    const [bar] = web.getAllByRole('navigation', { name: 'Breadcrumb' })
    fireEvent.click(within(bar!).getByRole('button', { name: 'Sample intake' }))
    await web.findByRole('region', { name: en['space.homeQuick'] }, { timeout: 5000 })
    fireEvent.click(sidebar.getByRole('button', { name: database.title }))
    const table = async () => within(await web.findByRole('region', { name: en['database.title'] }, { timeout: 5000 }))
    const preview = async (name: string) => {
      fireEvent.click(await (await table()).findByRole('button', { name }, { timeout: 5000 }))
      return within(await within(document.body).findByLabelText(name, { selector: 'aside, section, [role="dialog"]' }, { timeout: 5000 }))
    }
    // The inline discussion and the card peek share the right side of the shell.
    const discussion = () => web.queryByRole('complementary', { name: en['comment.action'] })
    const comment = () => fireEvent.click(web.getByRole('button', { name: en['comment.action'] }))
    comment()
    await expect.poll(discussion, { timeout: 5000 }).not.toBeNull()
    let peek = await preview(card.title)
    await expect.poll(discussion, { timeout: 5000 }).toBeNull()
    comment()
    await expect.poll(discussion, { timeout: 5000 }).not.toBeNull()
    await expect.poll(() => web.queryByRole('button', { name: 'Close preview' }), { timeout: 5000 }).toBeNull()
    peek = await preview(card.title)
    const title = peek.getByRole('textbox', { name: en['database.rowName'] })
    act(() => { title.focus() })
    fireEvent.change(title, { target: { value: 'Calibrated sample' } })
    fireEvent.click(peek.getByRole('button', { name: 'Close preview' }))
    await expect.poll(() => host.space.getPage(card.id)?.title, { timeout: 5000 }).toBe('Calibrated sample')
    await (await table()).findByRole('button', { name: 'Calibrated sample' }, { timeout: 5000 })

    peek = await preview('Calibrated sample')
    fireEvent.click(peek.getByRole('button', { name: 'Open as full page' }))
    await expect.poll(path, { timeout: 5000 }).toContain('Calibrated sample')
    expect(web.queryByRole('button', { name: 'Close preview' })).toBeNull()

    fireEvent.click(sidebar.getByRole('button', { name: database.title }))
    peek = await preview('Calibrated sample')
    fireEvent.click(peek.getByRole('button', { name: en.trash }))
    await expect.poll(() => web.queryByRole('button', { name: 'Close preview' }), { timeout: 5000 }).toBeNull()
    await expect.poll(() => host.space.getPage(card.id)?.lifecycle, { timeout: 5000 }).toBe('trashed')

    // A card removed elsewhere is withdrawn from the open preview, which then cannot expand.
    const { page: other } = await controller.createPage({ ...record, kind: 'content', title: 'Second sample', parentId: database.id })
    const announce = (reason: string) => {
      mock.streams.push('$events', { type: 'emit', event: 'space/changed', args: [{ spaceId: space.id, reason }] })
    }
    announce('page-created')
    await preview(other.title)
    await host.space.trashPage(other.id)
    announce('page-trashed')
    await within(document.body).findByText(en['space.cardUnavailable'], {}, { timeout: 5000 })
    fireEvent.click(within(document.body).getByRole('button', { name: 'Open as full page' }))
    expect(await within(document.body).findByText('Could not open the full page', {}, { timeout: 5000 })).toBeDefined()
  } finally {
    await host.dispose()
  }
}, 60_000)
