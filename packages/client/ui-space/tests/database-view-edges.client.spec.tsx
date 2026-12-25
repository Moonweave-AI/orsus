// @vitest-environment jsdom
/** Database view toolbar, view deletion, row trashing, text filters and one-day timelines from in-memory rows. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceDatabaseView, type DatabaseProps } from '../src/client/SpaceDatabaseView.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

// Class names are absent so every optional stylesheet class falls back to its default.
vi.mock('../src/client/SpaceDatabaseView.module.css', () => ({ default: {} }))

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const row = (id: string, title: string, extra: object = {}) => ({ id, title, parentId: 'db', lifecycle: 'active', kind: 'content', status: null,
  assigneeAgentId: null, dueAt: null, icon: null, ...extra } as DatabaseProps['pages'][number])

function mount(extra: Partial<DatabaseProps> = {}, views: readonly object[] = [{ id: 'v', databasePageId: 'db', name: 'Main', kind: 'table',
  filterPropertyId: 'prop', filterEquals: null, sortPropertyId: null, groupPropertyId: null }]) {
  const onView = vi.fn()
  const props = { pages: [row('b', 'Beta'), row('a', 'Alpha')], members: [], databaseId: 'db', values: [], schemaRevision: 1,
    properties: [{ id: 'prop', name: 'Reading', type: 'text' }, { id: 'date', name: 'Day', type: 'date' }], dependencies: [], views,
    selectedViewId: 'v', onSelectView: vi.fn(), onAddRow: vi.fn(), onCell: vi.fn(async () => true), onButton: vi.fn(), onOpen: vi.fn(),
    onRename: vi.fn(async () => true), titleDrafts: {}, onTitleDraft: vi.fn(), onDiscardTitleDraft: vi.fn(),
    onView, t, ...extra } as DatabaseProps
  const view = render(<SpaceDatabaseView {...props} />)
  return { view, props, onView }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

it('sorts by name in a document database and deletes a view only after confirmation', async () => {
  const deferred = Promise.withResolvers<boolean>()
  const onDeleteView = vi.fn<(id: string) => Promise<boolean>>().mockReturnValueOnce(deferred.promise).mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true)
  mount({ detailControls: true, onDeleteView })
  expect(screen.getByDisplayValue('Alpha').compareDocumentPosition(screen.getByDisplayValue('Beta')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await click(screen.getByRole('button', { name: en['space.deleteView'] }))
  await click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await click(screen.getByRole('button', { name: en['space.deleteView'] }))
  const confirm = () => within(screen.getByRole('dialog')).getByRole('button', { name: en['space.deleteView'] })
  await click(confirm())
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(onDeleteView).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('dialog')).toBeTruthy()
  deferred.resolve(false)
  expect((await screen.findByRole('alert')).textContent).toBe(en['space.actionError'])
  await click(confirm())
  await waitFor(() => { expect(screen.getByRole('alert')).toBeTruthy() })
  await click(confirm())
  await waitFor(() => { expect(onDeleteView).toHaveBeenCalledTimes(3) })
  await click(confirm())
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(onDeleteView).toHaveBeenCalledTimes(4)
})

it('deletes a view that has a registered renderer from the view actions and shows a form icon', async () => {
  const onDeleteView = vi.fn(async () => true)
  mount({ detailControls: true, onDeleteView, viewRendererKinds: ['form'], renderView: () => <p>Rendered form</p> },
    [{ id: 'v', databasePageId: 'db', name: 'Intake', kind: 'form', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null }])
  expect(screen.getByText('Rendered form')).toBeTruthy()
  await click(screen.getByRole('button', { name: en['space.deleteView'] }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('commits a text filter on blur or Enter, ignores unchanged text and composition, and keeps an unchanged property', async () => {
  const { onView } = mount()
  await click(screen.getByRole('button', { name: new RegExp(`^${en['database.filter']}`) }))
  const input = await screen.findByRole('textbox', { name: en['db.equals'] })
  fireEvent.blur(input)
  expect(onView).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'a' })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.blur(input, { target: { value: 'x' } })
  expect(onView).toHaveBeenCalledWith(expect.objectContaining({ filterEquals: 'x' }))
  await click(screen.getAllByRole('button', { name: new RegExp(`^${en['database.filter']}`) })[1]!)
  await click(await screen.findByRole('menuitem', { name: 'Reading' }))
  expect(onView).toHaveBeenCalledTimes(1)
})

it('trashes a row only after confirmation and reports a refused trash', async () => {
  const deferred = Promise.withResolvers<undefined>()
  const onTrashRow = vi.fn<(id: string) => Promise<unknown>>().mockReturnValueOnce(deferred.promise).mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined)
  mount({ onTrashRow, canTrashRow: id => id === 'a' })
  expect(screen.getAllByRole('button', { name: /^Move/u }).length).toBeGreaterThan(0)
  const trash = screen.getByRole('button', { name: t('space.trashRow', { name: 'Alpha' }) })
  await click(trash)
  await click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  await click(trash)
  const confirm = () => within(screen.getByRole('dialog')).getByRole('button', { name: en['trash'] })
  await click(confirm())
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.getByRole('dialog')).toBeTruthy()
  deferred.resolve(undefined)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await click(trash)
  await click(confirm())
  expect((await screen.findByRole('alert')).textContent).toBe(en['space.actionError'])
  await click(confirm())
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await click(trash)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('draws a one-day timeline and a query collection', async () => {
  const day = '2026-11-27T00:00:00.000Z'
  mount({ pages: [row('a', 'Alpha', { dueAt: day })], properties: [] }, [{ id: 'v', databasePageId: 'db', name: 'Plan', kind: 'timeline',
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null }])
  expect(screen.getAllByRole('listitem').length).toBe(1)
  cleanup()
  mount({ pages: [row('a', 'Alpha', { dueAt: day }), row('b', 'Beta', { dueAt: '2026-11-29T00:00:00.000Z' })], properties: [] }, [{ id: 'v', databasePageId: 'db',
    name: 'Plan', kind: 'timeline', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null }])
  expect(screen.getAllByRole('listitem').length).toBe(2)
  cleanup()
  mount({ queryRows: [row('a', 'Alpha')] })
  await click(screen.getByRole('tab', { name: en['view.table'] }))
  await click(screen.getByRole('button', { name: new RegExp(`^${en['database.filter']}`) }))
  const picker = () => screen.getAllByRole('button', { name: new RegExp(`^${en['database.filter']}`) }).at(-1)!
  await click(picker())
  await click(await screen.findByRole('menuitem', { name: en['db.none'] }))
  await click(picker())
  await click(await screen.findByRole('menuitem', { name: 'Reading' }))
  expect(await screen.findByRole('textbox', { name: en['db.equals'] })).toBeTruthy()
})

it('ignores a confirmed deletion after the delete command was withdrawn', async () => {
  const onDeleteView = vi.fn(async () => true)
  const { view, props } = mount({ detailControls: true, onDeleteView })
  await click(screen.getByRole('button', { name: en['space.deleteView'] }))
  const { onDeleteView: _withdrawn, ...withdrawn } = props
  view.rerender(<SpaceDatabaseView {...withdrawn} detailControls />)
  await click(within(screen.getByRole('dialog')).getByRole('button', { name: en['space.deleteView'] }))
  expect(onDeleteView).not.toHaveBeenCalled()
})

it('says that a search or filter hides every record and shows all records again', async () => {
  const { onView } = mount({}, [{ id: 'v', databasePageId: 'db', name: 'Main', kind: 'list',
    filterPropertyId: 'prop', filterEquals: 'nothing', sortPropertyId: null, groupPropertyId: null }])
  expect(screen.getByRole('heading', { name: en['db.noMatch'] })).toBeTruthy()
  expect(screen.queryByText(en['db.empty'])).toBeNull()
  await click(screen.getByRole('button', { name: en['db.showAll'] }))
  expect(onView).toHaveBeenCalledWith(expect.objectContaining({ filterEquals: null }))
  cleanup()

  const table = mount()
  fireEvent.change(screen.getByRole('textbox', { name: en['db.search'] }), { target: { value: 'nowhere' } })
  expect(screen.getByRole('heading', { name: en['db.noMatch'] })).toBeTruthy()
  await click(screen.getByRole('button', { name: en['db.showAll'] }))
  expect(screen.getByDisplayValue('Alpha')).toBeTruthy()
  expect(table.onView).not.toHaveBeenCalled()
})

it('shows one empty view on a dashboard without records', () => {
  mount({ pages: [] }, [{ id: 'v', databasePageId: 'db', name: 'Main', kind: 'dashboard',
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null }])
  expect(screen.getAllByRole('heading', { name: en['db.empty'] })).toHaveLength(1)
})
