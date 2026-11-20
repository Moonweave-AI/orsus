/** Default accessible/user copy for ds components. The app supplies localized values through DsLabelsProvider. */
import { createContext, useContext, type ReactNode } from 'react'

/** Copy keys the shared components need when a caller passes none. */
export interface DsLabels {
  close: string
  clear: string
  search: string
  noResults: string
  loading: string
  remove: string
  selectAll: string
  selectRow: string
  required: string
  more: string
  conflictTitle: string
  conflictBody: string
  reload: string
  keepMine: string
  cancel: string
  confirm: string
  dismiss: string
  holdHint: string
  notifications: string
  breadcrumb: string
  progress: string
  tabs: string
  view: string
}

/** English fallbacks; the lab's i18n layer overrides every key. */
export const defaultLabels: DsLabels = {
  close: 'Close',
  clear: 'Clear',
  search: 'Search',
  noResults: 'No results',
  loading: 'Loading',
  remove: 'Remove',
  selectAll: 'Select all rows',
  selectRow: 'Select row',
  required: 'Required',
  more: 'More',
  conflictTitle: 'This changed elsewhere',
  conflictBody: 'Someone updated this while you were editing. Reload to see their version or keep your changes.',
  reload: 'Reload',
  keepMine: 'Keep mine',
  cancel: 'Cancel',
  confirm: 'Confirm',
  dismiss: 'Dismiss',
  holdHint: 'Hold to confirm',
  notifications: 'Notifications',
  breadcrumb: 'Breadcrumb',
  progress: 'Progress',
  tabs: 'Tabs',
  view: 'View',
}

const LabelsContext = createContext<DsLabels>(defaultLabels)

/**
 * Provide localized default copy to every ds component below.
 * @param props.labels - partial overrides merged over the English defaults.
 */
export function DsLabelsProvider({ labels, children }: { labels: Partial<DsLabels>; children: ReactNode }) {
  return <LabelsContext.Provider value={{ ...defaultLabels, ...labels }}>{children}</LabelsContext.Provider>
}

/** Read the active default copy. */
export function useDsLabels(): DsLabels {
  return useContext(LabelsContext)
}
