/** The confirmation of the "Clear recent" command, with its undo. */
import type { ReactNode } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { HomeRecent } from './recents.ts'
import type { HomeTranslate } from './model.ts'

/** A list the command just cleared. */
export interface ClearedRecents {
  readonly member: string
  readonly pages: readonly HomeRecent[]
}

/**
 * Show the confirmation while a cleared list can still be restored.
 * @param props - the cleared list and the actions.
 * @returns the confirmation, or nothing.
 */
export function RecentCleared({ t, useCleared, onUndo, onDone }: {
  readonly t: HomeTranslate
  readonly useCleared: SnapshotSelectorHook<ClearedRecents | null>
  readonly onUndo: (cleared: ClearedRecents) => void
  readonly onDone: () => void
}): ReactNode {
  const cleared = useCleared(value => value)
  return cleared === null
    ? null
    : <Toast text={t('recent.cleared')} onDone={onDone}
      actions={[{ prefix: ' ', label: t('recent.undo'), onClick: () => { onUndo(cleared) } }]} />
}
