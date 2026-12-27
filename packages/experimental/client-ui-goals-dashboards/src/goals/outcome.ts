/** Conversion of workspace store results and cache views into what the Goals page reads. */
import { formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityOf, KindView, StoreResult, StoreUndo } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { GoalFields } from './entity.ts'
import type { GoalOutcome, GoalsView } from './Goals.tsx'
import { reasonKey } from './model.ts'

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** The goal kind served by the Goals Host domain. */
    goal: GoalFields
  }
}

/**
 * Convert an undo handle into the page's retry-free undo callback.
 * @param undo - handle of an applied action.
 * @returns a function that reverses the action and reports the outcome.
 */
function undoOf(undo: StoreUndo): () => Promise<GoalOutcome> {
  return async () => outcomeOf(await undo.undo())
}

/**
 * Convert a store result to a page outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains the failure.
 */
export function outcomeOf(result: StoreResult<unknown>): GoalOutcome {
  if (result.ok) {
    return {
      ok: true,
      ...result.value === null || result.value === undefined ? {} : { value: result.value },
      ...result.undo === undefined ? {} : { undo: undoOf(result.undo) },
    }
  }
  if (result.status === 'pending') return { ok: false, key: 'reason.pending' }
  if (result.status === 'in-use') {
    return {
      ok: false,
      key: 'reason.in-use',
      bindings: result.bindings.map(binding => binding.label ?? formatUiPrimitiveText('unnamed.item')),
    }
  }
  return { ok: false, key: reasonKey(result.status === 'unavailable' ? undefined : result.reason) }
}

/**
 * Convert the cache of the `goal` kind to the page's view.
 * @param view - cache of the kind; absent before the first load starts.
 * @returns loading until the first read settles, error when it failed with nothing cached, otherwise the goals.
 */
export function viewOf(view: KindView<EntityOf<'goal'>> | undefined): GoalsView {
  if (view === undefined || view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)) return { status: 'loading' }
  if (view.status === 'error' && view.items.length === 0) return { status: 'error' }
  return { status: 'ready', goals: view.items }
}
