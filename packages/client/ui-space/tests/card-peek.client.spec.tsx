// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { SidePeekContext } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceScreen } from '../src/client/store-types.ts'
import type { SpaceActions } from '../src/client/store.ts'
import { readSpaceCardPeekId, spaceCard, spaceCardCrumbs, spaceCardPeekId } from '../src/client/card-peek.ts'
import { SpaceCardPeek } from '../src/client/SpaceCardPeek.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const target = { spaceId: 's1', actorId: 'p1', pageId: 'row' }
const record = (id: string, parentId: string | null, patch: object = {}) =>
  ({ id, parentId, lifecycle: 'active', title: `Title ${id}`, spaceId: 's1', ...patch })

function screenOf(patch: Partial<SpaceScreen> = {}, role = 'owner'): SpaceScreen {
  return {
    spaceId: 's1', actorId: 'p1', error: null, titleDrafts: {}, cellDrafts: {}, avatars: {},
    snapshot: {
      space: { id: 's1' },
      pages: [record('db', null, { organizationRole: 'database' }), record('row', 'db')],
      databases: [{ pageId: 'db', revision: 1, properties: [] }],
      pageMeta: [{ pageId: 'row', propertyRevision: 1, properties: [] }],
      members: [{ principalId: 'p1', status: 'active', role }],
      principals: [], creatableParentPageIds: ['row'], propertyValues: [], agents: [], triggers: [],
    },
    ...patch,
  } as unknown as SpaceScreen
}

describe('Space card peek', () => {
  it('round-trips the Space, viewer and page in the peek identity', () => {
    expect(readSpaceCardPeekId(spaceCardPeekId(target))).toEqual(target)
    expect(readSpaceCardPeekId(spaceCardPeekId({ ...target, actorId: null })).actorId).toBeNull()
  })

  it('withholds a card from another Space, viewer, snapshot or lifecycle', () => {
    expect(spaceCard(screenOf(), target)?.page.title).toBe('Title row')
    for (const patch of [{ spaceId: 's2' }, { actorId: 'p2' }, { snapshot: null }] as Partial<SpaceScreen>[]) {
      expect(spaceCard(screenOf(patch), target)).toBeUndefined()
    }
    const base = screenOf().snapshot!
    const withPages = (pages: object[]) => screenOf({ snapshot: { ...base, pages } as unknown as SpaceScreen['snapshot'] })
    expect(spaceCard(withPages([record('db', null, { organizationRole: 'database' })]), target)).toBeUndefined()
    expect(spaceCard(withPages([record('db', null), record('row', 'db')]), target)).toBeUndefined()
    expect(spaceCard(withPages([record('db', null, { organizationRole: 'database' }),
      record('row', 'db', { lifecycle: 'trashed' })]), target)).toBeUndefined()
  })

  it('keeps one heading snapshot until a name changes and empties it when access ends', () => {
    const source = createSnapshotStore(screenOf())
    const crumbs = spaceCardCrumbs(source, spaceCardPeekId(target))
    const first = crumbs.getSnapshot()
    expect(first.map(crumb => crumb.label)).toEqual(['Title db', 'Title row'])
    source.set(screenOf())
    expect(crumbs.getSnapshot()).toBe(first)
    const listener = vi.fn()
    const off = crumbs.subscribe(listener)
    source.set(screenOf({ actorId: 'p2' }))
    expect(listener).toHaveBeenCalled()
    expect(crumbs.getSnapshot()).toEqual([])
    off()
  })

  function mount(initial: SpaceScreen) {
    const source = createSnapshotStore(initial)
    const actions = {
      updateTitleDraft: vi.fn(), renamePage: vi.fn(async () => true), discardTitleDraft: vi.fn(), trash: vi.fn(),
    }
    const guards: Array<() => boolean> = []
    let state = initial
    const useSpace = <T,>(select: (value: SpaceScreen) => T): T => select(state)
    const element = () => <SidePeekContext.Provider value={{ body: null, guard: (ask) => { guards.push(ask); return () => {} } }}>
      <SpaceCardPeek id={spaceCardPeekId(target)} useSpace={useSpace as never}
        actions={actions as unknown as SpaceActions} t={key => zh[key]} openPage={() => {}} />
    </SidePeekContext.Provider>
    const view = render(element())
    const show = (next: SpaceScreen) => { state = next; source.set(next); view.rerender(element()) }
    return { actions, guards, show }
  }

  it('saves the focused field when the peek asks to close, and trashes the card', () => {
    const view = mount(screenOf())
    const title = screen.getByRole('textbox', { name: zh['database.rowName'] })
    act(() => { title.focus() })
    fireEvent.change(title, { target: { value: 'Renamed' } })
    act(() => { expect(view.guards.at(-1)?.()).toBe(true) })
    expect(view.actions.renamePage).toHaveBeenCalled()
    act(() => { expect(view.guards.at(-1)?.()).toBe(true) })
    fireEvent.click(screen.getByRole('button', { name: zh.trash }))
    expect(view.actions.trash).toHaveBeenCalledWith('row')
  })

  it('restores the saved title after a refused rename', () => {
    const view = mount(screenOf({ titleDrafts: { row: { title: 'Refused', expectedTitle: 'Title row', status: 'error', error: 'Conflict' } } }))
    fireEvent.click(screen.getByRole('button', { name: zh['editor.restoreServer'] }))
    expect(view.actions.discardTitleDraft).toHaveBeenCalledWith('row')
  })

  it('removes the card and its fields once the viewer changes', () => {
    const view = mount(screenOf({ error: 'Save failed' }, 'member'))
    expect(screen.getByRole('alert').textContent).toContain('Save failed')
    expect(screen.queryByRole('button', { name: zh.trash })).toBeNull()
    view.show(screenOf({ actorId: 'p2' }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain(zh['space.cardUnavailable'])
  })
})
