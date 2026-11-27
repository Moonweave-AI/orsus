/** The dashboard page's hierarchical path: the page and the open dashboard. */

import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'

/** The dashboard the page currently shows. */
export interface DashboardCrumb {
  readonly id: string
  readonly label: string
  /** Return to the list. */
  readonly close: () => void
}

/**
 * Create the page's path.
 * @param panel - read the localized page name.
 * @returns the source, a command naming the open dashboard until its disposer runs, and a copy refresh.
 */
export function dashboardBreadcrumbs(panel: () => string): {
  readonly source: {
    readonly getSnapshot: () => readonly Crumb[]
    readonly subscribe: (listener: () => void) => () => void
  }
  readonly showDetail: (detail: DashboardCrumb) => () => void
  readonly refresh: () => void
} {
  let open: DashboardCrumb | undefined
  const derive = (): readonly Crumb[] => {
    const detail = open
    return [
      { id: 'dashboards', label: panel(), ...detail === undefined ? {} : { select: detail.close } },
      ...detail === undefined ? [] : [{ id: `dashboards:${detail.id}`, label: detail.label }],
    ]
  }
  let path = derive()
  const listeners = new Set<() => void>()
  const refresh = (): void => {
    path = derive()
    for (const listener of [...listeners]) listener()
  }
  return {
    source: {
      getSnapshot: () => path,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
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
