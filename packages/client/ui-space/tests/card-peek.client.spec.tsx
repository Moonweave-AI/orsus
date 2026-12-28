// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SidePeekContext } from '@moonweaveai/orsus-client-ui-primitives'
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
  } as SpaceScreen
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
    const withPages = (pages: object[]) => screenOf({ snapshot: { ...base, pages } as SpaceScreen['snapshot'] })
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
      updateTitleDraft: vi.fn<SpaceActions['updateTitleDraft']>(),
      renamePage: vi.fn<SpaceActions['renamePage']>(async () => true),
      discardTitleDraft: vi.fn<SpaceActions['discardTitleDraft']>(),
      trash: vi.fn<SpaceActions['trash']>(async () => true),
      updateCellDraft: vi.fn<SpaceActions['updateCellDraft']>(),
      discardCellDraft: vi.fn<SpaceActions['discardCellDraft']>(),
      setCell: vi.fn<SpaceActions['setCell']>(async () => true),
    }
    const closePeek = vi.fn()
    const guards: Array<() => boolean> = []
    let state = initial
    const useSpace = <T,>(select: (value: SpaceScreen) => T): T => select(state)
    const element = () => <SidePeekContext.Provider value={{ body: null, guard: (ask) => { guards.push(ask); return () => {} } }}>
      <SpaceCardPeek id={spaceCardPeekId(target)} useSpace={useSpace}
        actions={actions as Pick<SpaceActions, keyof typeof actions> as SpaceActions}
        t={key => zh[key]} openPage={() => {}} closePeek={closePeek} />
    </SidePeekContext.Provider>
    const view = render(element())
    const show = (next: SpaceScreen) => { state = next; source.set(next); view.rerender(element()) }
    return { actions, guards, show, closePeek, unmount: view.unmount }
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
    expect(screen.getByRole('alert').textContent).toContain(zh['space.actionError'])
    expect(screen.queryByRole('button', { name: zh.trash })).toBeNull()
    view.show(screenOf({ actorId: 'p2' }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain(zh['space.cardUnavailable'])
  })

  it('closes after its Trash command succeeds, and stays open when it is refused or the body is gone', async () => {
    const accepted = mount(screenOf())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.trash })) })
    expect(accepted.closePeek).toHaveBeenCalledTimes(1)
    cleanup()
    const refused = mount(screenOf())
    refused.actions.trash.mockResolvedValueOnce(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.trash })) })
    expect(refused.closePeek).not.toHaveBeenCalled()
    cleanup()
    const replaced = mount(screenOf())
    const pending = Promise.withResolvers<boolean>()
    replaced.actions.trash.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: zh.trash }))
    replaced.unmount()
    await act(async () => { pending.resolve(true) })
    expect(replaced.closePeek).not.toHaveBeenCalled()
  })

  it('shows a busy body while access is rechecked and the unavailable notice when the recheck fails', () => {
    const view = mount(screenOf({ status: 'ready' }))
    view.show(screenOf({ status: 'ready', accessStale: true }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
    view.show(screenOf({ status: 'error', error: 'Access withdrawn', accessStale: true }))
    expect(screen.getByRole('status').textContent).toContain(zh['space.cardUnavailable'])
  })

  const withNote = (patch: Partial<SpaceScreen> = {}) => {
    const base = screenOf()
    return screenOf({ ...patch, snapshot: { ...base.snapshot, databases: [{ pageId: 'db', revision: 1,
      properties: [{ id: 'note', name: 'Note', type: 'text' }] }] } as SpaceScreen['snapshot'] })
  }
  const note = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Note' })

  it('retains typed cell text outside the editor before it is submitted', () => {
    const view = mount(withNote())
    fireEvent.focus(note())
    fireEvent.change(note(), { target: { value: 'half typed' } })
    expect(view.actions.updateCellDraft).toHaveBeenLastCalledWith('row', 'note', 'half typed', null)
    view.show(withNote({ accessStale: true, status: 'ready' }))
    view.show(withNote({ cellDrafts: { row: { note: { text: 'half typed', expectedText: null } } } }))
    expect(note().value).toBe('half typed')
  })

  it('follows a retained draft owned by another editor until that draft is released', () => {
    const view = mount(withNote())
    view.show(withNote({ cellDrafts: { row: { note: { text: 'typed elsewhere', expectedText: null } } } }))
    expect(note().value).toBe('typed elsewhere')
    view.show(withNote({ cellDrafts: { row: { note: { text: 'typed elsewhere, more', expectedText: null } } } }))
    expect(note().value).toBe('typed elsewhere, more')
    view.show(withNote())
    expect(note().value).toBe('')
    expect(screen.queryByRole('button', { name: zh['editor.restoreServer'] })).toBeNull()
  })

  it('withholds Trash in SpaceCardPeek for unbound or non-owner platform-account viewers when actorId is null', () => {
    const anonymousTarget = { spaceId: 's1', actorId: null, pageId: 'row' }
    const makeAnonScreen = (localOwnerPrincipalId: string | null): SpaceScreen => ({
      ...screenOf({ actorId: null, localOwnerAttached: true, localOwnerPrincipalId }),
      snapshot: {
        ...screenOf().snapshot!,
        members: [
          { principalId: 'local-owner-s1', status: 'active', role: 'owner', spaceId: 's1', roleDescription: '' },
          { principalId: 'account-owner:viewer', status: 'active', role: 'member', spaceId: 's1', roleDescription: '' },
        ],
      } as SpaceScreen['snapshot'],
    })
    const actions = {
      updateTitleDraft: vi.fn<SpaceActions['updateTitleDraft']>(),
      renamePage: vi.fn<SpaceActions['renamePage']>(async () => true),
      discardTitleDraft: vi.fn<SpaceActions['discardTitleDraft']>(),
      trash: vi.fn<SpaceActions['trash']>(async () => true),
      updateCellDraft: vi.fn<SpaceActions['updateCellDraft']>(),
      discardCellDraft: vi.fn<SpaceActions['discardCellDraft']>(),
      setCell: vi.fn<SpaceActions['setCell']>(async () => true),
    }
    const unbound = makeAnonScreen(null)
    const { rerender } = render(
      <SpaceCardPeek id={spaceCardPeekId(anonymousTarget)} useSpace={sel => sel(unbound)}
        actions={actions as Pick<SpaceActions, keyof typeof actions> as SpaceActions}
        t={key => zh[key]} openPage={() => {}} closePeek={() => {}} />,
    )
    expect(screen.queryByRole('button', { name: zh.trash })).toBeNull()

    const memberViewer = makeAnonScreen('account-owner:viewer')
    rerender(
      <SpaceCardPeek id={spaceCardPeekId(anonymousTarget)} useSpace={sel => sel(memberViewer)}
        actions={actions as Pick<SpaceActions, keyof typeof actions> as SpaceActions}
        t={key => zh[key]} openPage={() => {}} closePeek={() => {}} />,
    )
    expect(screen.queryByRole('button', { name: zh.trash })).toBeNull()

    const ownerViewer = makeAnonScreen('local-owner-s1')
    rerender(
      <SpaceCardPeek id={spaceCardPeekId(anonymousTarget)} useSpace={sel => sel(ownerViewer)}
        actions={actions as Pick<SpaceActions, keyof typeof actions> as SpaceActions}
        t={key => zh[key]} openPage={() => {}} closePeek={() => {}} />,
    )
    expect(screen.getByRole('button', { name: zh.trash })).toBeTruthy()
  })
})
