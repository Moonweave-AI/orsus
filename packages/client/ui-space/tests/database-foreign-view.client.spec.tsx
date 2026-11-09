// @vitest-environment jsdom
/** A saved view of a kind the page cannot draw, or with a registered renderer, is drawn by the page owner's callback. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  IconCordisPluginOutlineRegular,
  IconFlatListOutlineRegular,
  IconGaugeOutlineRegular,
  IconPlanOutlineRegular,
  IconQueueOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import { SpaceDatabaseView, type DatabaseProps } from '../src/client/SpaceDatabaseView.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

const flat = { filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null }
const foreign = [
  { id: 'plan', databasePageId: 'db', name: 'Plan', kind: 'gantt', ...flat },
  { id: 'other-db', databasePageId: 'elsewhere', name: 'Elsewhere', kind: 'gantt', ...flat },
]
const other = { id: 'second', databasePageId: 'db', name: 'Second', kind: 'workload', ...flat }

function props(overrides: Partial<DatabaseProps>): DatabaseProps {
  return {
    pages: [], members: [], databaseId: 'db', values: [], properties: [], dependencies: [], views: [],
    selectedViewId: null, onSelectView: () => {}, onAddRow: () => {}, onCell: async () => true, onButton: () => {},
    onOpen: () => {}, onRename: async () => true, titleDrafts: {}, onTitleDraft: () => {}, onDiscardTitleDraft: () => {},
    t: translate, ...overrides,
  }
}

it('selects a view of an undrawable kind and draws it in place of the toolbar and rows', () => {
  const onSelectView = vi.fn()
  const renderView = vi.fn((view: { id: string }) => <p>drawn {view.id}</p>)
  const { rerender } = render(<SpaceDatabaseView {...props({ views: foreign, renderView, onSelectView })} />)
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('tab', { name: 'Table' })).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Elsewhere' })).toBeNull()
  expect(screen.getByText('drawn plan')).toBeTruthy()
  expect(screen.queryByLabelText(translate('db.search'))).toBeNull()
  expect(renderView).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'plan', kind: 'gantt' }))
  rerender(<SpaceDatabaseView {...props({ views: [...foreign, other], renderView, onSelectView, selectedViewId: 'second' })} />)
  expect(screen.getByRole('tab', { name: 'Second' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: 'Plan' }))
  expect(onSelectView).toHaveBeenCalledWith('plan')
})

it('draws nothing for a selected undrawable view without a render callback and ignores views of a query collection', () => {
  const { rerender } = render(<SpaceDatabaseView {...props({ views: foreign, selectedViewId: 'plan' })} />)
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByLabelText(translate('db.search'))).toBeNull()
  rerender(<SpaceDatabaseView {...props({ views: foreign, selectedViewId: 'plan', queryRows: [] })} />)
  expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull()
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
})

it('lets a registered renderer take over a drawable kind and keeps flat rendering when none is registered', () => {
  const board = { id: 'lanes', databasePageId: 'db', name: 'Lanes', kind: 'board', ...flat }
  const table = { id: 'main', databasePageId: 'db', name: 'Main', kind: 'table', ...flat }
  const renderView = vi.fn((view: { id: string }) => <p>drawn {view.id}</p>)
  const hasViewRenderer = vi.fn((kind: string) => kind === 'board')
  const { rerender } = render(<SpaceDatabaseView {...props({ views: [table, board], selectedViewId: 'lanes', renderView, hasViewRenderer })} />)
  expect(hasViewRenderer).toHaveBeenCalledWith('board')
  expect(screen.getByText('drawn lanes')).toBeTruthy()
  expect(screen.queryByLabelText(translate('db.search'))).toBeNull()
  rerender(<SpaceDatabaseView {...props({ views: [table, board], selectedViewId: 'main', renderView, hasViewRenderer })} />)
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
  expect(screen.queryByText(/^drawn/)).toBeNull()
  renderView.mockClear()
  rerender(<SpaceDatabaseView {...props({ views: [table, board], selectedViewId: 'lanes', renderView, hasViewRenderer: () => false })} />)
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
  rerender(<SpaceDatabaseView {...props({ views: [table, board], selectedViewId: 'lanes', renderView })} />)
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
  expect(renderView).not.toHaveBeenCalled()
})

it('marks each saved view tab with an icon for its kind and a plugin icon for kinds without one', () => {
  const kinds = ['list', 'gantt', 'workload', 'activity', 'mind-map'] as const
  const icons = [IconFlatListOutlineRegular, IconPlanOutlineRegular, IconGaugeOutlineRegular, IconQueueOutlineRegular,
    IconCordisPluginOutlineRegular]
  const views = kinds.map(kind => ({ id: kind, databasePageId: 'db', name: kind, kind, ...flat }))
  render(<SpaceDatabaseView {...props({ views, renderView: () => null })} />)
  kinds.forEach((kind, index) => {
    const Icon = icons[index]!
    const expected = render(<Icon />).container.innerHTML
    expect(screen.getByRole('tab', { name: kind }).querySelector('svg')?.outerHTML).toBe(expected)
  })
})
