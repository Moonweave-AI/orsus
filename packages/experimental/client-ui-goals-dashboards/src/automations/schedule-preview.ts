/** Upcoming fire times of a schedule draft, computed with the engine's own next-fire function. */

import { nextFires } from '@moonweaveai/dsh-experimental-automations/types'
import { compileDraft } from './compile.ts'
import type { EditorDraft, EditorLimits } from './types.ts'

/**
 * The next fire times of a draft whose trigger is a valid schedule.
 * @param draft - form state.
 * @param limits - deployment caps used to compile the draft.
 * @param after - epoch milliseconds the search starts after.
 * @param count - how many fire times to return.
 * @returns ascending fire times, or an empty list when the trigger is not a valid schedule.
 */
export function upcomingRuns(draft: EditorDraft, limits: EditorLimits, after: number, count: number): readonly number[] {
  if (draft.triggerKind !== 'schedule') return []
  const trigger = compileDraft({ ...draft, name: draft.name || 'preview', scopePage: draft.scopePage || 'preview' }, limits)?.trigger
  if (trigger?.kind !== 'schedule') return []
  const { kind: _kind, ...timing } = trigger
  return nextFires(timing, after, count)
}
