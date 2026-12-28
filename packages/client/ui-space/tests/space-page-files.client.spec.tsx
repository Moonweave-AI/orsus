// @vitest-environment jsdom
/** SpacePage file bodies: rectangle selection, HTML bytes, Markdown references and CSV editing through the Store. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import { disposeFixtures, fixture, patched, t } from './space-page-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

const upload = (f: Awaited<ReturnType<typeof fixture>>, name: string, mediaType: string, bytes: Buffer) =>
  f.host.space.upload({ spaceId: f.spaceId, parentId: null, fileName: name, mediaType, data: bytes.toString('base64'), authorId: 'owner' })

it('ignores pointer moves without a press, cancels a drag, and drops empty rectangles', async () => {
  const f = await fixture()
  const { page } = await upload(f, 'figure.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'))
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(page.id) })
  f.mount()
  const region = screen.getByLabelText(en['file.rect'])
  vi.spyOn(region, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  Object.defineProperties(region, { setPointerCapture: { value: vi.fn() }, releasePointerCapture: { value: vi.fn() } })
  const pointer = (type: string, clientX: number, clientY: number) => fireEvent(region, new MouseEvent(type, { bubbles: true, clientX,
    clientY }))
  pointer('pointermove', 5, 5)
  expect(region.querySelector('span')).toBeNull()
  pointer('pointerdown', 10, 10)
  pointer('pointermove', 20, 20)
  expect(region.querySelector('span')).not.toBeNull()
  fireEvent(region, new MouseEvent('pointercancel', { bubbles: true }))
  pointer('pointermove', 30, 30)
  const rect = region.querySelector('span')?.getAttribute('style')
  expect(rect).toContain('width: 10px')
  pointer('pointerup', 30, 30)
  pointer('pointerdown', 50, 50)
  pointer('pointerup', 50, 50)
  expect(screen.queryByRole('textbox', { name: en['comment.placeholder'] })).toBeNull()
})

it('renders video with a rectangle selector and HTML bytes in a sandboxed frame', async () => {
  const f = await fixture()
  const video = await upload(f, 'clip.mp4', 'video/mp4', Buffer.from([0, 1, 2, 3]))
  const html = await upload(f, 'page.html', 'text/html', Buffer.from([0xff, 0xfe, 0x3c, 0x70, 0x3e]))
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(video.page.id) })
  const view = f.mount()
  expect(view.container.querySelector('video')).not.toBeNull()
  expect(screen.getByLabelText(en['file.rect']).querySelector('video')).not.toBeNull()
  await act(async () => { await f.store.selectPage(html.page.id) })
  await waitFor(() => { expect(view.container.querySelector('iframe')?.getAttribute('title')).toBe('page.html') })
  expect(view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe('')
})

it('opens retained references from a Markdown file, reports failures, and keeps the source editor reachable', async () => {
  const f = await fixture()
  const target = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const link = contentReferenceLink({ type: 'page', spaceId: f.spaceId, pageId: target.page.id })
  const doc = await f.host.space.createPage({ spaceId: f.spaceId, title: 'notes.md', kind: 'content', bodyKind: 'file',
    mediaType: 'text/markdown', text: `[retained](${link}) [plain](https://example.com)\n\n[^1]: note` })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(doc.page.id) })
  const open = vi.fn().mockRejectedValueOnce(new Error('cannot open')).mockResolvedValue(undefined)
  const view = render(<SpacePage {...f.props} openContentReference={open} />)
  const anchors = await waitFor(() => {
    const found = view.container.querySelectorAll('a')
    expect(found.length).toBeGreaterThan(1)
    return found
  })
  fireEvent.click(view.container.querySelector('p')!)
  fireEvent.click(anchors[1]!)
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(anchors[0]!)
  expect((await screen.findByRole('alert')).textContent).toContain(t('space.actionError'))
  fireEvent.click(screen.getByRole('button', { name: t('file.source') }))
  fireEvent.click(screen.getByRole('button', { name: t('file.preview') }))
  expect(screen.getByRole('button', { name: t('file.source') })).toBeTruthy()
})

it('keeps CSV cell edits in a draft that saves, fails, retries and restores the server copy', async () => {
  const f = await fixture()
  const csv = await f.host.space.createPage({ spaceId: f.spaceId, title: 'data.csv', kind: 'content', bodyKind: 'file',
    mediaType: 'text/csv', text: 'a,b\n1,2\n' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(csv.page.id) })
  const view = f.mount()
  const cell = async (row: number, column: number) => screen.findByRole<HTMLInputElement>('textbox', { name: t('editor.cell', { row, column }) })
  const first = await cell(1, 1)
  fireEvent.blur(first)
  fireEvent.focus(first)
  fireEvent.change(first, { target: { value: 'a2' } })
  fireEvent.change(first, { target: { value: 'a3' } })
  fireEvent.change(first, { target: { value: 'a' } })
  fireEvent.blur(first)
  expect(first.value).toBe('a')
  let release: (value: { ok: false; error: { code: 'gateway/internal'; message: string; details: object } }) => void = () => {}
  const failure = { ok: false as const, error: { code: 'gateway/internal' as const, message: 'disk full', details: {} } }
  const save = vi.spyOn(f.host.api, 'saveText').mockImplementationOnce(() => new Promise((resolve) => { release = resolve as typeof release }))
  fireEvent.focus(first)
  fireEvent.change(first, { target: { value: 'saved' } })
  fireEvent.blur(first)
  expect((await screen.findByRole('status')).textContent).toBe(t('editor.saving'))
  save.mockResolvedValueOnce(failure as never)
  await act(async () => { release(failure) })
  await waitFor(() => { expect(view.container.querySelector('[role=status]')?.textContent).toContain('disk full') })
  const status = within(view.container.querySelector<HTMLElement>('[role=status]')!)
  save.mockRestore()
  await act(async () => { fireEvent.click(status.getByRole('button', { name: t('editor.retry') })) })
  await waitFor(() => { expect(view.container.querySelector('[role=status]')).toBeNull() })
  const server = await f.host.space.createPage({ spaceId: f.spaceId, title: 'two.csv', kind: 'content', bodyKind: 'file', mediaType: 'text/csv', text: 'q\n' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(server.page.id) })
  const only = await cell(1, 1)
  vi.spyOn(f.host.api, 'saveText').mockResolvedValue(failure as never)
  fireEvent.focus(only)
  fireEvent.change(only, { target: { value: 'lost' } })
  fireEvent.blur(only)
  const restore = await screen.findByRole('button', { name: t('editor.restoreServer') })
  await act(async () => { fireEvent.click(restore) })
  await waitFor(() => { expect(view.container.querySelector('[role=status]')).toBeNull() })
  expect((await cell(1, 1)).value).toBe('q')
})

it('previews HTML and CSV bytes and keeps byte-backed CSV cells read-only', async () => {
  const f = await fixture()
  const doc = await f.host.space.createPage({ spaceId: f.spaceId, title: 'raw.bin', kind: 'content', bodyKind: 'file', mediaType: 'text/plain', text: 'x' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(doc.page.id) })
  let body = { kind: 'bytes' as const, mediaType: 'text/html', data: btoa('<b>hi</b>') }
  const props = patched(f.props, screen => ({ ...screen, body }))
  const view = render(<SpacePage {...props} />)
  expect(view.container.querySelector('iframe')?.getAttribute('srcdoc')).toBe('<b>hi</b>')
  body = { kind: 'bytes', mediaType: 'application/x-csv', data: btoa('a,b\n1,2\n') }
  view.rerender(<SpacePage {...props} />)
  const cell = await screen.findByRole<HTMLInputElement>('textbox', { name: t('editor.cell', { row: 2, column: 1 }) })
  expect(cell.readOnly).toBe(true)
  fireEvent.focus(cell)
  fireEvent.change(cell, { target: { value: '9' } })
  fireEvent.blur(cell)
  expect(cell.value).toBe('9')
})

it('reports non-Error reference failures, ignores text-node clicks and offers recovery for failed Markdown drafts', async () => {
  const f = await fixture()
  const target = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const link = contentReferenceLink({ type: 'page', spaceId: f.spaceId, pageId: target.page.id })
  const doc = await f.host.space.createPage({ spaceId: f.spaceId, title: 'notes.md', kind: 'content', bodyKind: 'file',
    mediaType: 'text/markdown', text: `[retained](${link}) text` })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(doc.page.id) })
  const retry = vi.spyOn(f.actions, 'retryDocument')
  const props = patched({ ...f.props, openContentReference: async () => { throw 'plain failure' } }, screen => ({ ...screen,
    documentDrafts: { [doc.page.id]: { text: `draft body [retained](${link})`, blocks: [], baseRevisionId: doc.revision.id, status: 'error', error: 'save refused' } } }))
  const view = render(<SpacePage {...props} />)
  const anchor = await waitFor(() => {
    const found = view.container.querySelector('a')
    expect(found).not.toBeNull()
    return found!
  })
  expect(view.container.textContent).toContain('draft body')
  fireEvent.click(anchor.firstChild!)
  await waitFor(() => { expect(screen.getAllByRole('alert').some(node => node.textContent.startsWith(t('space.actionError')))).toBe(true) })
  fireEvent(document.createTextNode('x'), new MouseEvent('click', { bubbles: true }))
  const alert = screen.getAllByRole('alert').find(node => node.textContent?.includes('save refused'))!
  fireEvent.click(within(alert).getByRole('button', { name: t('editor.retry') }))
  expect(retry).toHaveBeenCalledWith(doc.page.id)
  fireEvent.click(within(alert).getByRole('button', { name: t('file.source') }))
  expect(screen.getByRole('button', { name: t('file.preview') })).toBeTruthy()
})

it('clears a CSV cell draft after an accepted save unless the cell was edited again meanwhile', async () => {
  const f = await fixture()
  const csv = await f.host.space.createPage({ spaceId: f.spaceId, title: 'grid.csv', kind: 'content', bodyKind: 'file',
    mediaType: 'text/csv', text: 'a,b\n' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(csv.page.id) })
  f.mount()
  const cell = await screen.findByRole<HTMLInputElement>('textbox', { name: t('editor.cell', { row: 1, column: 1 }) })
  fireEvent.focus(cell)
  fireEvent.change(cell, { target: { value: 'one' } })
  fireEvent.blur(cell)
  await waitFor(() => {
    const body = f.store.getSnapshot().body
    expect(body?.kind === 'text' && body.text).toContain('one')
  })
  await waitFor(() => { expect(cell.value).toBe('one') })
  let finish: () => void = () => {}
  vi.spyOn(f.actions, 'saveDocument').mockImplementationOnce(() => new Promise((resolve) => { finish = () => { resolve(true) } }))
  fireEvent.focus(cell)
  fireEvent.change(cell, { target: { value: 'two' } })
  fireEvent.blur(cell)
  fireEvent.change(cell, { target: { value: 'three' } })
  await act(async () => { finish() })
  expect(cell.value).toBe('three')
})

it('shows the confirmation notice for a CSV draft awaiting review', async () => {
  const f = await fixture()
  const csv = await f.host.space.createPage({ spaceId: f.spaceId, title: 'review.csv', kind: 'content', bodyKind: 'file',
    mediaType: 'text/csv', text: 'a\n' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(csv.page.id) })
  const props = patched(f.props, screen => ({ ...screen, documentDrafts: { [csv.page.id]: { text: 'a\n', blocks: [], baseRevisionId: csv.revision.id,
    status: 'confirmation', error: null } } }))
  render(<SpacePage {...props} />)
  expect((await screen.findByRole('status')).textContent).toBe(t('editor.confirmation'))
})
