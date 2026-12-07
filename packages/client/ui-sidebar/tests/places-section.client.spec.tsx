// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'
import { FavoritesSection, RecentSection, type PlacesSectionProps } from '../src/client/PlacesSection.tsx'
import { en } from '../src/client/locales.ts'
import type { Place, Places } from '../src/client/places.ts'

afterEach(cleanup)

const id = (value: string) => value as MainPanelId
const labels: Record<string, string> = en
const t = ((key: string) => labels[key] ?? key) as PlacesSectionProps['t']

function props(places: Places, active: string | null, wide = true) {
  const openPlace = vi.fn()
  const togglePin = vi.fn()
  const unpin = vi.fn()
  const clearRecent = vi.fn()
  const value = {
    wide, expandSidebar: vi.fn(), t, openPlace, togglePin, unpin, clearRecent,
    activePlace: (panel: MainPanelId | null): Place | undefined => panel === null ? undefined : { panel, label: `Label ${panel}` },
    usePlaces: <R,>(select: (places: Places) => R) => select(places),
    usePanels: <R,>(select: (panels: readonly { id: MainPanelId }[]) => R) =>
      select([{ id: id('a') }, { id: id('b') }, { id: id('home') }]),
    usePanelInfo: <R,>(select: (info: { activePanelId: MainPanelId | null }) => R) =>
      select({ activePanelId: active === null ? null : id(active) }),
  } as never as PlacesSectionProps
  return { value, openPlace, togglePin, unpin, clearRecent }
}

describe('FavoritesSection', () => {
  it('lists registered favorites, opens and unpins them, and folds', () => {
    const { value, openPlace, unpin } = props({ favorites: [{ panel: id('a'), label: 'Alpha' }, { panel: id('gone'), label: 'Gone' }], recent: [] }, 'a')
    render(<FavoritesSection {...value} />)
    expect(screen.queryByText('Gone')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pin this page' })).toBeNull()
    fireEvent.click(screen.getByText('Alpha'))
    expect(openPlace).toHaveBeenCalledWith('a')
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
    expect(unpin).toHaveBeenCalledWith('a')
    fireEvent.click(screen.getByRole('button', { name: 'Expand or collapse Favorites' }))
    expect(screen.queryByText('Alpha')).toBeNull()
  })

  it('renders nothing in the rail or when no favorites are pinned', () => {
    expect(render(<FavoritesSection {...props({ favorites: [], recent: [] }, 'b', false).value} />).container.innerHTML).toBe('')
    expect(render(<FavoritesSection {...props({ favorites: [], recent: [] }, 'b').value} />).container.innerHTML).toBe('')
    expect(render(<FavoritesSection {...props({ favorites: [], recent: [] }, null).value} />).container.innerHTML).toBe('')
  })
})

describe('RecentSection', () => {
  it('starts collapsed, lists registered recent places when expanded, and clears them', () => {
    const { value, openPlace, clearRecent } = props({ favorites: [], recent: [{ panel: id('b'), label: 'Beta' }, { panel: id('gone'), label: 'Gone' }] }, null)
    render(<RecentSection {...value} />)
    expect(screen.queryByText('Beta')).toBeNull()
    expect(screen.queryByText('Gone')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand or collapse Recent' }))
    expect(screen.queryByText('Gone')).toBeNull()
    fireEvent.click(screen.getByText('Beta'))
    expect(openPlace).toHaveBeenCalledWith('b')
    fireEvent.click(screen.getByRole('button', { name: 'Clear recent' }))
    expect(clearRecent).toHaveBeenCalled()
  })

  it('renders nothing in the rail or when nothing is registered', () => {
    expect(render(<RecentSection {...props({ favorites: [], recent: [{ panel: id('b'), label: 'Beta' }] }, null, false).value} />).container.innerHTML).toBe('')
    expect(render(<RecentSection {...props({ favorites: [], recent: [{ panel: id('gone'), label: 'Gone' }] }, null).value} />).container.innerHTML).toBe('')
  })
})
