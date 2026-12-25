/** Plugin page selection shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@moonweaveai/orsus-client-store'

/** The list, or the one bundle, built-in entry, or bundle row whose detail is open over it. */
type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'package'; readonly name: string }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string }

/** The navigation value of the page's own tab; contributed tabs use their registration ids. */
export const INSTALLED_TAB = 'installed'

/** `tab` is {@link INSTALLED_TAB} or the id of a `plugins.tab` entry. */
type NavigationState = { view: View; tab: string }
type NavigationActions = {
  setView: (draft: NavigationState, view: View) => void
  setTab: (draft: NavigationState, tab: string) => void
}

/**
 * Create plugin page selection before the first page render.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(): EngineStoreHandle<NavigationState, NavigationActions> {
  return defineStore({
    init: (): NavigationState => ({ view: { kind: 'list' }, tab: INSTALLED_TAB }),
    actions: {
      setView: (draft, view: View) => { draft.view = view },
      setTab: (draft, tab: string) => { draft.tab = tab },
    },
  })
}
