// @vitest-environment jsdom
/** Saved views of kinds the database page cannot draw get a tab and are drawn by the page owner's callback. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

function props(overrides: Partial<DatabaseProps>): DatabaseProps {
  return {
    pages: [], members: [], databaseId: 'db', values: [], properties: [], dependencies: [], views: [],
    selectedViewId: null, onSelectView: () => {}, onAddRow: () => {}, onCell: async () => true, onButton: () => {},
    onOpen: () => {}, onRename: async () => true, titleDrafts: {}, onTitleDraft: () => {}, onDiscardTitleDraft: () => {},
    t: translate, ...overrides,
  }
}

it('selects a foreign view tab and draws it in place of the toolbar and rows', () => {
  const onSelectView = vi.fn()
  const renderForeignView = vi.fn((view: { id: string }) => <p>drawn {view.id}</p>)
  const { rerender } = render(<SpaceDatabaseView {...props({ views: foreign, renderForeignView, onSelectView })} />)
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('false')
  expect(screen.getByRole('tab', { name: 'Table' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('tab', { name: 'Elsewhere' })).toBeNull()
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Plan' }))
  expect(onSelectView).toHaveBeenCalledWith('plan')
  rerender(<SpaceDatabaseView {...props({ views: foreign, renderForeignView, onSelectView, selectedViewId: 'plan' })} />)
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('tab', { name: 'Table' }).getAttribute('aria-selected')).toBe('false')
  expect(screen.getByText('drawn plan')).toBeTruthy()
  expect(screen.queryByLabelText(translate('db.search'))).toBeNull()
  expect(renderForeignView).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'plan', kind: 'gantt' }))
})

it('draws nothing for a selected foreign view without a render callback and ignores foreign views of a query collection', () => {
  const { rerender } = render(<SpaceDatabaseView {...props({ views: foreign, selectedViewId: 'plan' })} />)
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByLabelText(translate('db.search'))).toBeNull()
  rerender(<SpaceDatabaseView {...props({ views: foreign, selectedViewId: 'plan', queryRows: [] })} />)
  expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull()
  expect(screen.getByLabelText(translate('db.search'))).toBeTruthy()
})

it('keeps a drawable saved view selected beside a foreign view tab', () => {
  const table = { id: 'main', databasePageId: 'db', name: 'Main', kind: 'table', ...flat }
  render(<SpaceDatabaseView {...props({ views: [table, ...foreign], renderForeignView: view => <p>drawn {view.id}</p> })} />)
  expect(screen.getByRole('tab', { name: 'Main' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('tab', { name: 'Plan' }).getAttribute('aria-selected')).toBe('false')
  expect(screen.queryByText('drawn plan')).toBeNull()
})
