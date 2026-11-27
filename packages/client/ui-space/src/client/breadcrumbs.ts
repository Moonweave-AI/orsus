/** The Space panel's hierarchical path, derived from the selected Space, surface and page. */
import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceKey } from './locales.ts'
import type { SpaceScreen } from './store-types.ts'
import type { SpaceSurface } from './navigation.ts'

/** Everything the path is derived from. */
export interface SpaceBreadcrumbInputs {
  readonly screen: HostObservable<SpaceScreen>
  readonly t: (key: SpaceKey) => string
  /** Observe locale changes. */
  readonly subscribeLocale: (listener: () => void) => () => void
  /** Show a Space surface of the selected Space. */
  readonly open: (surface: 'home' | 'settings') => void
  readonly openPage: (pageId: string) => void
}

type Leaf = Exclude<SpaceSurface, 'home' | 'page' | 'members' | 'members-invite' | 'settings' | 'settings-folders' | 'reference'>

const leafKeys: Readonly<Record<Leaf, SpaceKey>> = {
  trash: 'space.pageTrash', all: 'space.all', create: 'create.title', inbox: 'shell.inbox', tasks: 'task.overview',
  templates: 'shell.templates', mounts: 'mounts.heading', external: 'external.new', agent: 'agent.new', help: 'help.entry',
}

/**
 * Derive Space, Space name, then the open page with its ancestors or the open surface.
 * Without a selected Space the path is empty.
 * @param inputs - the Space screen, copy and navigation commands.
 * @returns the path source and the disposer of its subscriptions.
 */
export function spaceBreadcrumbs(inputs: SpaceBreadcrumbInputs): {
  readonly source: ObservableSnapshot<readonly Crumb[]>
  readonly dispose: () => void
} {
  const { screen, t } = inputs
  const home = (): void => { inputs.open('home') }
  const derive = (): readonly Crumb[] => {
    const state = screen.getSnapshot()
    const space = state.spaces.find(item => item.id === state.spaceId)
    if (space === undefined) return []
    const root: Crumb[] = [
      { id: 'space', label: t('space.label'), select: home },
      { id: `space:${space.id}`, label: space.title, select: home },
    ]
    const surface = state.surface ?? 'page'
    if (surface === 'home') return root
    if (surface === 'reference') {
      return [...root, { id: 'space:reference', label: state.contentReference?.title ?? t('reference.section') }]
    }
    if (surface === 'page') {
      const pages = state.snapshot?.space.id === space.id ? state.snapshot.pages.filter(item => item.lifecycle === 'active') : []
      const chain: typeof pages = []
      let current = pages.find(item => item.id === state.pageId)
      while (current !== undefined && !chain.includes(current)) {
        chain.unshift(current)
        const parentId: string | null = current.parentId
        current = pages.find(item => item.id === parentId)
      }
      return [...root, ...chain.map(page => ({
        id: `space:page:${page.id}`, label: page.title, select: () => { inputs.openPage(page.id) },
      }))]
    }
    const settings: Crumb = { id: 'space:settings', label: t('settings.heading'), select: () => { inputs.open('settings') } }
    if (surface === 'settings' || surface === 'settings-folders') return [...root, settings]
    if (surface === 'members' || surface === 'members-invite') {
      return [...root, settings, { id: 'space:members', label: t('page.members') }]
    }
    return [...root, { id: `space:${surface}`, label: t(leafKeys[surface]) }]
  }
  const store = createSnapshotStore<readonly Crumb[]>(derive())
  let shown = signature(store.getSnapshot())
  const refresh = (): void => {
    const next = derive()
    // The bar re-renders only when a level or its name changes.
    const nextShown = signature(next)
    if (nextShown === shown) return
    shown = nextShown
    store.set(next)
  }
  const offs = [screen.subscribe(refresh), inputs.subscribeLocale(refresh)]
  return { source: store, dispose: () => { for (const off of offs) off() } }
}

function signature(path: readonly Crumb[]): string {
  return JSON.stringify(path.map(crumb => [crumb.id, crumb.label]))
}
