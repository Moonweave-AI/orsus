import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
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
  } as SpaceScreen)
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
  it('lists the Space name and the open page with its ancestors without a redundant Space root', async () => {
    const view = setup({ pageId: 'b' })
    expect(view.labels()).toEqual(['Research', 'Title a', 'Title b'])
    const crumbs = view.path.source.getSnapshot()
    expect(crumbs[0]?.omitSpaceRoot).toBe(true)
    await crumbs[0]?.select?.()
    expect(view.open.mock.calls).toEqual([['home']])
    await crumbs[1]?.select?.()
    expect(view.openPage).toHaveBeenCalledWith('a')
  })

  it('stops at the Space name for the landing and for a page that is gone', () => {
    const view = setup({ pageId: 'gone' })
    expect(view.labels()).toEqual(['Research'])
    view.show({ surface: 'home', pageId: 'a' })
    expect(view.labels()).toEqual(['Research'])
    view.show({ surface: 'page', snapshot: null })
    expect(view.labels()).toEqual(['Research'])
  })

  it('keeps Space-global surfaces unnested from any individual Space', () => {
    const view = setup({ surface: 'all' })
    expect(view.path.source.getSnapshot()).toEqual([{ id: 'space:all', label: en['space.all'], omitSpaceRoot: true }])
    view.show({ surface: 'create' })
    expect(view.path.source.getSnapshot()).toEqual([{ id: 'space:create', label: en['create.title'], omitSpaceRoot: true }])
    view.show({ spaceId: null, surface: 'all' })
    expect(view.path.source.getSnapshot()).toEqual([{ id: 'space:all', label: en['space.all'], omitSpaceRoot: true }])
  })

  it('nests members under settings and names other surfaces', async () => {
    const view = setup({ surface: 'members' })
    expect(view.labels()).toEqual(['Research', 'Space settings', 'Members'])
    await view.path.source.getSnapshot()[0]?.select?.()
    expect(view.open).toHaveBeenLastCalledWith('home')
    await view.path.source.getSnapshot()[1]?.select?.()
    expect(view.open).toHaveBeenLastCalledWith('settings')
    view.show({ surface: 'settings-folders' })
    expect(view.labels()).toEqual(['Research', 'Space settings'])
    view.show({ surface: 'trash' })
    expect(view.labels()).toEqual(['Research', en['space.pageTrash']])
    view.show({ surface: 'reference' })
    expect(view.labels()).toEqual(['Research', en['reference.section']])
    view.show({ contentReference: { title: 'Pinned' } as NonNullable<SpaceScreen['contentReference']> })
    expect(view.labels()).toEqual(['Research', 'Pinned'])
  })

  it('ignores a parent cycle', () => {
    const view = setup({ pageId: 'x',
      snapshot: { space: { id: 's1' }, pages: [page('x', 'y'), page('y', 'x')] } as SpaceScreen['snapshot'] })
    expect(view.labels()).toEqual(['Research', 'Title y', 'Title x'])
  })

  it('hides without a Space, follows the locale and stops after disposal', () => {
    const view = setup({ surface: 'home' })
    const first = view.path.source.getSnapshot()
    view.show({ pageId: 'a' })
    expect(view.path.source.getSnapshot()).toBe(first)
    view.show({ surface: 'settings' })
    view.translate('~')
    for (const listener of view.locale) listener()
    expect(view.labels()).toEqual(['Research', `~${en['settings.heading']}`])
    view.show({ surface: 'home', spaceId: null })
    expect(view.labels()).toEqual([])
    view.path.dispose()
    view.show({ spaceId: 's1' })
    expect(view.labels()).toEqual([])
    expect(view.locale.size).toBe(0)
  })
})
