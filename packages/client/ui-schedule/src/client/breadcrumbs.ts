/** The Automations page's hierarchical path: its navigation group, the page, and the open task or rule. */

import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'

/** The task or rule the page currently shows in detail. */
export interface ScheduleDetailCrumb {
  readonly id: string
  readonly label: string
  /** Return to the list. */
  readonly close: () => void
}

/** The path source and the command the page uses to name its open detail. */
export interface ScheduleBreadcrumbs {
  readonly source: ObservableSnapshot<readonly Crumb[]>
  /**
   * Append the open detail until the returned disposer runs.
   * @param detail - identity, current name, and the return command.
   * @returns the disposer that removes this detail only.
   */
  readonly showDetail: (detail: ScheduleDetailCrumb) => () => void
  /** Recompute localized names. */
  readonly refresh: () => void
}

/**
 * Create the page's path.
 * @param labels - read the localized group and page names.
 * @returns the source and its commands.
 */
export function scheduleBreadcrumbs(labels: () => { readonly group: string; readonly panel: string }): ScheduleBreadcrumbs {
  let open: ScheduleDetailCrumb | undefined
  const derive = (): readonly Crumb[] => {
    const copy = labels()
    const detail = open
    return [
      { id: 'schedules:group', label: copy.group },
      { id: 'schedules', label: copy.panel, ...detail === undefined ? {} : { select: detail.close } },
      ...detail === undefined ? [] : [{ id: `schedules:${detail.id}`, label: detail.label }],
    ]
  }
  const store = createSnapshotStore<readonly Crumb[]>(derive())
  const refresh = (): void => { store.set(derive()) }
  return {
    source: store,
    showDetail: (detail) => {
      open = detail
      refresh()
      return () => {
        if (open !== detail) return
        open = undefined
        refresh()
      }
    },
    refresh,
  }
}
