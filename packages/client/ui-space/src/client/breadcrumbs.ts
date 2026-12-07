/** The Space panel's hierarchical path, derived from the selected Space, surface and page. */
import type { Crumb } from '@moonweaveai/cantilune-client-ui-layout/client'
import { createDerivedStore, type ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import type { HostObservable } from '@moonweaveai/cantilune-client-ui-slots'
import type { SpaceKey } from './locales.ts'
import type { SpaceScreen } from './store-types.ts'
import type { SpaceSurface } from './navigation.ts'
import { displayPageTitle } from './page-title.ts'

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

type Leaf = Exclude<SpaceSurface, 'home' | 'page' | 'members' | 'members-invite' | 'settings' | 'settings-folders' | 'reference' | 'all' | 'create'>

const leafKeys: Readonly<Record<Leaf, SpaceKey>> = {
  trash: 'space.pageTrash', inbox: 'shell.inbox', tasks: 'task.overview',
  templates: 'shell.templates', external: 'external.new', agent: 'agent.new', help: 'help.entry',
}

/**
 * Derive the Space breadcrumb path for the active surface or page.
 * Space-global surfaces (`all`, `create`) omit the Space root; Space-scoped surfaces start at the Space title.
 * Without a selected Space, Space-scoped surfaces produce an empty path.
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
    const surface = state.surface ?? 'page'
    if (surface === 'all') return [{ id: 'space:all', label: t('space.all'), omitSpaceRoot: true }]
    if (surface === 'create') return [{ id: 'space:create', label: t('create.title'), omitSpaceRoot: true }]
    const space = state.spaces.find(item => item.id === state.spaceId)
    if (space === undefined) return []
    const root: Crumb[] = [
      { id: `space:${space.id}`, label: space.title, select: home, omitSpaceRoot: true },
    ]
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
        id: `space:page:${page.id}`, label: displayPageTitle(page.title, t('page.new')), select: () => { inputs.openPage(page.id) },
      }))]
    }
    const settings: Crumb = { id: 'space:settings', label: t('settings.heading'), select: () => { inputs.open('settings') } }
    if (surface === 'settings' || surface === 'settings-folders') return [...root, settings]
    if (surface === 'members' || surface === 'members-invite') {
      return [...root, settings, { id: 'space:members', label: t('page.members') }]
    }
    return [...root, { id: `space:${surface}`, label: t(leafKeys[surface]) }]
  }
  return createDerivedStore(derive, crumbSignature, [
    listener => screen.subscribe(listener), listener => inputs.subscribeLocale(listener),
  ])
}

/**
 * Identify what the breadcrumb bar displays; it re-renders only when a level or its name changes.
 * @param path - breadcrumb levels.
 * @returns text that differs when a level identity or label differs.
 */
export function crumbSignature(path: readonly Crumb[]): string {
  return JSON.stringify(path.map(crumb => [crumb.id, crumb.label]))
}
