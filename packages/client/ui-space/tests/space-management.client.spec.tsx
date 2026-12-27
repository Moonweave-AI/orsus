// @vitest-environment jsdom
/** Space lifecycle controls backed by the real registry. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceIdentityInputs } from '../src/client/SpaceIdentityInputs.tsx'
import { SpaceSettings } from '../src/client/SpaceSettings.tsx'
import { SpaceTrash } from '../src/client/SpaceTrash.tsx'
import { zh } from '../src/client/locales.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

const t = makeTranslate(zh)
afterEach(cleanup)

it('stores a rename, checks the exact Space name before deletion, and restores it on undo', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Field notes')
    const id = store.getSnapshot().spaceId
    if (id === null) throw new Error('The fixture did not create a Space')
    const actions = createSpaceActions(store)
    const exit = vi.fn<(undo: () => Promise<boolean>, message: string) => void>()
    const started = vi.fn<() => void>()
    function Settings() {
      const state = useSyncExternalStore(store.subscribe.bind(store), store.getSnapshot.bind(store))
      return <SpaceSettings space={state.snapshot?.space} actions={actions} t={t} canManage folders={null} onExit={exit}
        onLifecycleStart={started}
        onOpenMembers={() => {}} onBrowseFiles={() => {}} />
    }
    render(<Settings />)
    fireEvent.change(screen.getByRole('textbox', { name: zh['space.name'] }), { target: { value: 'Observation notes' } })
    fireEvent.change(screen.getByRole('textbox', { name: zh['space.purpose'] }), { target: { value: 'Rainfall records' } })
    fireEvent.click(screen.getByRole('radio', { name: zh['space.accent.teal'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['icon.choose'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'globe' }))
    fireEvent.click(screen.getByRole('button', { name: zh['space.save'] }))
    await screen.findByText(zh['space.saved'])
    expect(host.space.getSpace(id)).toMatchObject({ title: 'Observation notes',
      settings: { icon: 'icon:lucide:globe:default', accent: 'teal', purpose: 'Rainfall records' } })
    const tab = screen.getByRole('tab', { name: zh['space.general'] })
    fireEvent.keyDown(tab, { key: 'End' })
    fireEvent.click(screen.getByRole('button', { name: zh['space.deleteAction'] }))
    const modal = screen.getByRole('dialog', { name: t('space.deleteConfirm', { name: 'Observation notes' }) })
    const field = within(modal).getByRole('textbox')
    const submit = within(modal).getByRole<HTMLButtonElement>('button', { name: zh['space.deleteAction'] })
    fireEvent.change(field, { target: { value: 'Observation' } })
    expect(submit.disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'Observation notes' } })
    expect(started).not.toHaveBeenCalled()
    fireEvent.click(submit)
    // Announced before the Host answers, so an earlier Undo offer leaves at once.
    expect(started).toHaveBeenCalledOnce()
    await waitFor(() => { expect(exit).toHaveBeenCalledTimes(1) })
    expect(host.space.getSpace(id)?.deleted).toMatchObject({ wasArchived: false })
    expect(store.getSnapshot().spaces.some(space => space.id === id)).toBe(false)
    const [undo] = exit.mock.calls[0]!
    await expect(undo()).resolves.toBe(true)
    expect(host.space.getSpace(id)?.archived).toBe(false)
    expect(host.space.getSpace(id)?.deleted).toBeNull()
  } finally {
    cleanup()
    await host.dispose()
  }
})

it('permanently deletes a trashed page only after a completed keyboard hold', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Documents')
    await store.createPage('content', 'Discarded draft')
    const id = store.getSnapshot().pageId
    if (id === null) throw new Error('The fixture did not create a page')
    await expect(store.saveDocument(id, 'Content to erase', [
      { id: 'paragraph', type: 'paragraph', text: 'Content to erase' },
    ])).resolves.toBe(true)
    await expect(store.purgePage(id)).resolves.toBe(false)
    expect(host.space.getPage(id)?.lifecycle).toBe('active')
    await store.trash(id)
    const actions = createSpaceActions(store)
    function Trash() {
      const state = useSyncExternalStore(store.subscribe.bind(store), store.getSnapshot.bind(store))
      return <SpaceTrash pages={state.snapshot?.pages ?? []} actions={actions} t={t} canPurge onBack={() => {}} />
    }
    render(<Trash />)
    const hold = screen.getByRole('button', { name: t('space.trashPurge', { name: 'Discarded draft' }) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.keyDown(hold, { key: 'Enter' })
      fireEvent.keyUp(hold, { key: 'Enter' })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(host.space.getPage(id)?.lifecycle).toBe('trashed')
      fireEvent.keyDown(hold, { key: ' ' })
      act(() => { vi.advanceTimersByTime(1000) })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => { expect(screen.getByText(zh['space.trashEmpty'])).toBeTruthy() }, { timeout: 10000 })
    expect(host.space.getPage(id)?.lifecycle).toBe('purged')
    expect(host.space.listRevisions(id).every(revision => revision.text === null && revision.blocks.length === 0)).toBe(true)
  } finally {
    cleanup()
    await host.dispose()
  }
})

it('keeps the icon library closed until requested and returns the selected icon', async () => {
  const setIcon = vi.fn()
  render(<SpaceIdentityInputs icon={null} accent="teal" setIcon={setIcon} setAccent={vi.fn()} disabled={false} t={t} />)
  expect(screen.queryByRole('button', { name: 'heart' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: t('icon.choose') }))
  fireEvent.click(await screen.findByRole('button', { name: 'heart' }))
  expect(setIcon).toHaveBeenCalledWith('icon:lucide:heart:default')
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'heart' })).toBeNull() })
})
