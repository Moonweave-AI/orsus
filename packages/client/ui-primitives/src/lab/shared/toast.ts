/** Toast seam of the lab kit: components push notices, the application renders them. */
import { createContext, useContext } from 'react'

/** One notice a kit component asks the application to show. */
export interface LabToast {
  v: 'info' | 'success' | 'error' | 'warning' | 'loading'
  /** Caller-localized title. */
  title: string
  desc?: string
  action?: string
  onAction?: () => void
  sticky?: boolean
}

/** Pushes a notice into the application's toast host. */
export type LabToastPush = (toast: LabToast) => void

/** Supplies the application's toast host to kit components; without a provider notices are dropped. */
export const LabToastContext = createContext<LabToastPush>(() => undefined)

/**
 * Read the toast host.
 * @returns the push function.
 */
export function useLabToast(): LabToastPush {
  return useContext(LabToastContext)
}
