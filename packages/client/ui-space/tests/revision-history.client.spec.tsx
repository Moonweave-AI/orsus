// @vitest-environment jsdom
/** Historical document bodies remain off the active snapshot and load only after expansion. */
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SpaceRevisionHistory } from '../src/client/SpaceRevisionHistory.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en } from '../src/client/locales.ts'
import { api } from './space-api.ts'

afterEach(cleanup)

it('pages metadata and acquires only the expanded body, releasing it when collapsed or closed', async () => {
  const host = await api({ revisionPageLimit: 2 })
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Historical documents')
    await store.createPage('content', 'Evolving document')
    const pageId = store.getSnapshot().pageId!
    for (let index = 1; index <= 5; index++) await store.save(`Actual revision ${index}`)
    expect(store.getSnapshot().snapshot!.revisions.filter(revision => revision.pageId === pageId)).toHaveLength(1)
    await store.loadRevisionHistory(pageId)
    expect(store.getSnapshot().revisionHistory?.items).toHaveLength(2)
    expect(store.getSnapshot().revisionHistory?.items.every(item => !('text' in item) && !('blocks' in item))).toBe(true)
    const actions = createSpaceActions(store)
    function History() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      return <SpaceRevisionHistory pageId={pageId} history={state.revisionHistory} actions={actions}
        t={(key, values) => Object.entries(values ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])} />
    }
    render(<History />)
    expect(screen.queryByText('Actual revision 5')).toBeNull()
    const latest = store.getSnapshot().revisionHistory!.items[0]!
    const row = screen.getByText(en['revision.inspect'].replace('{sequence}', String(latest.sequence))).closest('details')!
    await act(async () => { row.open = true; fireEvent(row, new Event('toggle')) })
    await screen.findByText('Actual revision 5')
    expect(Object.keys(store.getSnapshot().revisionHistory!.details)).toEqual([latest.id])
    await act(async () => { row.open = false; fireEvent(row, new Event('toggle')) })
    await waitFor(() => { expect(store.getSnapshot().revisionHistory!.details).toEqual({}) })
    expect(screen.queryByText('Actual revision 5')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['history.more'] }))
    await waitFor(() => { expect(store.getSnapshot().revisionHistory?.items).toHaveLength(4) })
    act(() => { store.closeRevisionHistory() })
    expect(store.getSnapshot().revisionHistory).toBeNull()
  } finally { await host.dispose() }
})

it('discards a real historical response when its dialog closes before the transport finishes', async () => {
  const host = await api()
  const acquired = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  try {
    // The open page's own body is read the same way, so only the history dialog's read is held.
    let holding = false
    const store = new SpaceScreenStore({ ...host.api, pageRevision: async (request) => {
      const response = await host.api.pageRevision(request)
      if (!holding) return response
      acquired.resolve(undefined)
      await release.promise
      return response
    } })
    await store.createSpace('Closed history')
    await store.createPage('content', 'Historical response')
    const pageId = store.getSnapshot().pageId!
    await store.save('Authorized historical content')
    await store.loadRevisionHistory(pageId)
    const revisionId = store.getSnapshot().revisionHistory!.items[0]!.id
    holding = true
    const loading = store.loadRevisionDetail(pageId, revisionId)
    await acquired.promise
    store.closeRevisionHistory()
    release.resolve(undefined)
    await loading
    expect(store.getSnapshot().revisionHistory).toBeNull()
  } finally { release.resolve(undefined); await host.dispose() }
})

it('says that a page has no revisions, and reads them again after a failed load', () => {
  const load = vi.fn(async () => {})
  const actions = { ...createSpaceActions(new SpaceScreenStore({} as never)), loadRevisionHistory: load }
  const history = { pageId: 'page', actorId: 'owner', items: [], details: {}, loading: false, error: null, nextBeforeSequence: null }
  const view = render(<SpaceRevisionHistory pageId="page" history={history} actions={actions} t={key => en[key]} />)
  expect(screen.getByRole('heading', { name: en['history.empty'] })).toBeTruthy()
  view.rerender(<SpaceRevisionHistory pageId="page" history={{ ...history, error: 'offline' }} actions={actions} t={key => en[key]} />)
  expect(screen.queryByRole('heading', { name: en['history.empty'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(load).toHaveBeenCalledWith('page', null)
})
