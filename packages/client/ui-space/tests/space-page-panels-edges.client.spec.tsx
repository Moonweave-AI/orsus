// @vitest-environment jsdom
/** SpacePage inbox, template list and named-sharing form driven through the real Store with patched notices and history. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { disposeFixtures, fixture, patched, t } from './space-page-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

const notice = (id: string, pageId: string, kind: 'mention' | 'comment' | 'assignment' | 'update', extra: object = {}) =>
  ({ id, spaceId: 's', principalId: 'owner', pageId, kind, summary: `${kind} summary`, createdAt: '2026-11-01T00:00:00Z', readAt: null, archivedAt: null, ...extra })

it('filters inbox notices by kind, titles them by page or kind, and marks them read or archived', async () => {
  const f = await fixture()
  const page = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Known page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await f.store.refresh()
  const mark = vi.spyOn(f.actions, 'markInbox').mockResolvedValue(undefined)
  const props = patched(f.props, screen => screen.snapshot === null ? screen : ({ ...screen, snapshot: { ...screen.snapshot, notices: [
    notice('a', page.page.id, 'mention'), notice('b', 'gone', 'comment', { readAt: '2026-11-02T00:00:00Z' }),
    notice('c', 'gone', 'assignment'), notice('d', 'gone', 'update', { archivedAt: '2026-11-02T00:00:00Z' }),
  ] as never } }))
  await act(async () => { f.store.navigate('inbox') })
  render(<SpacePage {...props} openPage={f.props.openPage} />)
  expect(screen.getByText('Known page')).toBeTruthy()
  expect(screen.getByText(t('inbox.comment'), { selector: 'span' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: t('inbox.update') }))
  expect(screen.getByText(t('inbox.emptyKind'))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: t('inbox.showAll') }))
  expect(screen.getByText('Known page')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: t('inbox.mention') }))
  expect(screen.queryByText(t('inbox.empty'))).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: t('inbox.all') }))
  fireEvent.click(screen.getByRole('button', { name: t('shell.read') }))
  fireEvent.click(screen.getByRole('button', { name: t('shell.archiveInbox') }))
  expect(mark.mock.calls).toEqual([[false], [true]])
  const open = vi.spyOn(f.props, 'openPage')
  fireEvent.click(screen.getByText('Known page'))
  expect(open).not.toHaveBeenCalled()
})

it('lists template pages and opens one', async () => {
  const f = await fixture()
  const page = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Meeting template', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await f.store.refresh()
  const open = vi.fn()
  const props = patched({ ...f.props, openPage: open }, screen => screen.snapshot === null ? screen : ({
    ...screen,
    snapshot: {
      ...screen.snapshot,
      pages: screen.snapshot.pages.map(item => item.id === page.page.id ? { ...item, tags: ['template'] } : item),
    },
  }))
  await act(async () => { f.store.navigate('templates') })
  render(<SpacePage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: `${t('shell.templates')} Meeting template` }))
  await waitFor(() => { expect(open.mock.calls.length + (f.store.getSnapshot().pageId === page.page.id ? 1 : 0)).toBeGreaterThan(0) })
})

it('submits named sharing with a pinned revision and expiry and surfaces history failures', async () => {
  const f = await fixture()
  const page = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Shared', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(page.page.id); f.store.show('page') })
  const share = vi.spyOn(f.actions, 'sharePage').mockResolvedValue(undefined)
  const load = vi.spyOn(f.actions, 'loadRevisionHistory').mockResolvedValue(undefined)
  const history = { pageId: page.page.id, actorId: 'owner', items: [{ id: 'rev-1', pageId: page.page.id, sequence: 1 }], nextBeforeSequence: 1,
    loading: false, error: 'history down', details: {} }
  let state: typeof history & { loading: boolean } = history
  const props = patched(f.props, screen => ({ ...screen, revisionHistory: state as never }))
  const view = render(<SpacePage {...props} />)
  fireEvent.click((await screen.findAllByRole('button', { name: t('page.share') })).at(-1)!)
  const dialog = await screen.findByRole('dialog')
  const form = within(dialog)
  const select = async (label: string, option: string) => {
    fireEvent.click(form.getByRole('button', { name: new RegExp(label, 'u') }))
    fireEvent.click(await screen.findByRole('menuitem', { name: option }))
  }
  await select(t('share.pin'), '1')
  await select(t('share.level'), t('share.edit'))
  fireEvent.change(form.getByLabelText(t('share.expiry')), { target: { value: '2026-12-01T10:00' } })
  fireEvent.click(form.getByRole('button', { name: t('editor.retry') }))
  fireEvent.click(form.getByRole('button', { name: t('history.more') }))
  expect(load).toHaveBeenCalledTimes(3)
  fireEvent.click(form.getByRole('button', { name: t('share.save') }))
  expect(share).toHaveBeenCalledWith('edit', expect.any(String), 'rev-1', new Date('2026-12-01T10:00').toISOString(), null)
  state = { ...history, loading: true, error: null as never, nextBeforeSequence: null as never }
  view.rerender(<SpacePage {...props} />)
  const again = within(await screen.findByRole('dialog'))
  fireEvent.click(again.getByRole('button', { name: new RegExp(t('share.pin'), 'u') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: t('share.pin') }))
  fireEvent.change(again.getByLabelText(t('share.expiry')), { target: { value: '' } })
  fireEvent.click(again.getByRole('button', { name: t('share.save') }))
  expect(share).toHaveBeenLastCalledWith('edit', expect.any(String), null, null, null)
})
