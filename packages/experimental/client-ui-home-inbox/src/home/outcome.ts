/** Conversion of workspace store results and cache views into what the Home page reads. */
import type { EntityOf, KindView, StoreResult, StoreUndo } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { HomeFields } from './entity.ts'
import { en, type HomeKey } from './locales.ts'

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** The per-member Home aggregate served by the Home Host domain. */
    home: HomeFields
  }
}

/** What the page reads from the workspace store. */
export type HomeView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly home: EntityOf<'home'> }

/** Result of one action as the page needs it. */
export type HomeOutcome =
  | { readonly ok: true; readonly value: unknown; readonly undo?: () => Promise<HomeOutcome> }
  | { readonly ok: false; readonly key: HomeKey }

function undoOf(undo: StoreUndo): () => Promise<HomeOutcome> {
  return async () => outcomeOf(await undo.undo())
}

/**
 * Convert a store result to a page outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with the action value and an undo callback when the action can be reversed, otherwise the dictionary key
 * that explains the failure.
 */
export function outcomeOf(result: StoreResult<unknown>): HomeOutcome {
  if (result.ok) {
    return result.undo === undefined ? { ok: true, value: result.value } : { ok: true, value: result.value, undo: undoOf(result.undo) }
  }
  if (result.status === 'pending') return { ok: false, key: 'reason.pending' }
  if (result.status === 'unavailable') return { ok: false, key: 'reason.unavailable' }
  const key = `reason.${result.reason.key}`
  return { ok: false, key: key in en ? key as HomeKey : 'reason.generic' }
}

/**
 * Convert the cache of the `home` kind to the page's view.
 * @param view - cache of the kind; absent before the first load starts.
 * @returns loading until the first read settles, error when it failed with nothing cached, otherwise the member's aggregate.
 */
export function viewOf(view: KindView<EntityOf<'home'>> | undefined): HomeView {
  const [home] = view?.items ?? []
  if (home !== undefined) return { status: 'ready', home }
  if (view === undefined || view.status === 'idle') return { status: 'loading' }
  return view.status === 'loading' ? { status: 'loading' } : { status: 'error' }
}
