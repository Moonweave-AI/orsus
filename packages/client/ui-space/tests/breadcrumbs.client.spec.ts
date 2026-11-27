import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { spaceBreadcrumbs } from '../src/client/breadcrumbs.ts'
import { en } from '../src/client/locales.ts'

const page = (id: string, parentId: string | null, lifecycle = 'active') => ({ id, parentId, lifecycle, title: `Title ${id}` })

function setup(patch: Partial<SpaceScreen> = {}) {
  const screen = createSnapshotStore({
    spaceId: 's1', pageId: null,
    spaces: [{ id: 's1', title: 'Research' }],
    snapshot: { space: { id: 's1' }, pages: [page('a', null), page('b', 'a'), page('gone', null, 'trashed')] },
    ...patch,
  } as unknown as SpaceScreen)
  const locale = new Set<() => void>()
  let prefix = ''
  const open = vi.fn()
  const openPage = vi.fn()
  const path = spaceBreadcrumbs({
    screen,
    t: key => `${prefix}${en[key]}`,
    subscribeLocale: (listener) => { locale.add(listener); return () => { locale.delete(listener) } },
    open, openPage,
  })
  const show = (next: Partial<SpaceScreen>) => { screen.set({ ...screen.getSnapshot(), ...next }) }
  const labels = () => path.source.getSnapshot().map(crumb => crumb.label)
  return { screen, path, show, labels, open, openPage, locale, translate: (value: string) => { prefix = value } }
}

describe('Space breadcrumbs', () => {
  it('lists the Space, its name and the open page with its ancestors', async () => {
    const view = setup({ pageId: 'b' })
    expect(view.labels()).toEqual(['Space', 'Research', 'Title a', 'Title b'])
    const crumbs = view.path.source.getSnapshot()
    await crumbs[0]?.select?.()
    await crumbs[1]?.select?.()
    expect(view.open.mock.calls).toEqual([['home'], ['home']])
    await crumbs[2]?.select?.()
    expect(view.openPage).toHaveBeenCalledWith('a')
  })

  it('stops at the Space name for the landing and for a page that is gone', () => {
    const view = setup({ pageId: 'gone' })
    expect(view.labels()).toEqual(['Space', 'Research'])
    view.show({ surface: 'home', pageId: 'a' })
    expect(view.labels()).toEqual(['Space', 'Research'])
    view.show({ surface: 'page', snapshot: null })
    expect(view.labels()).toEqual(['Space', 'Research'])
  })

  it('nests members under settings and names other surfaces', async () => {
    const view = setup({ surface: 'members' })
    expect(view.labels()).toEqual(['Space', 'Research', 'Space settings', 'Members'])
    await view.path.source.getSnapshot()[2]?.select?.()
    expect(view.open).toHaveBeenLastCalledWith('settings')
    view.show({ surface: 'settings-folders' })
    expect(view.labels()).toEqual(['Space', 'Research', 'Space settings'])
    view.show({ surface: 'trash' })
    expect(view.labels().at(-1)).toBe(en['space.pageTrash'])
    view.show({ surface: 'reference' })
    expect(view.labels().at(-1)).toBe(en['reference.section'])
    view.show({ contentReference: { title: 'Pinned' } as NonNullable<SpaceScreen['contentReference']> })
    expect(view.labels().at(-1)).toBe('Pinned')
  })

  it('ignores a parent cycle', () => {
    const view = setup({ pageId: 'x',
      snapshot: { space: { id: 's1' }, pages: [page('x', 'y'), page('y', 'x')] } as unknown as SpaceScreen['snapshot'] })
    expect(view.labels()).toEqual(['Space', 'Research', 'Title y', 'Title x'])
  })

  it('hides without a Space, follows the locale and stops after disposal', () => {
    const view = setup({ surface: 'home' })
    const first = view.path.source.getSnapshot()
    view.show({ pageId: 'a' })
    expect(view.path.source.getSnapshot()).toBe(first)
    view.translate('~')
    for (const listener of view.locale) listener()
    expect(view.labels()[0]).toBe('~Space')
    view.show({ spaceId: null })
    expect(view.labels()).toEqual([])
    view.path.dispose()
    view.show({ spaceId: 's1' })
    expect(view.labels()).toEqual([])
    expect(view.locale.size).toBe(0)
  })
})
