/** Shared back-navigation header row for Customize detail pages. */
import { createContext, useContext, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import css from './Customize.module.css'

/** Props of {@link DetailBackRow}. */
export interface DetailBackRowProps {
  /** Localized label pointing back to the Customize hub. */
  readonly label: string
  /** Callback fired when the back button is activated. */
  readonly onBack: () => void
}

/** Whether the header above the page already shows the way back as a breadcrumb. */
export const HeaderShowsWayBack = createContext(false)

/**
 * Render the consistent ghost back button row atop plugin and skill detail views.
 * @param props - button label and back handler.
 * @returns the back-navigation row element, or nothing where the header already shows the way back.
 */
export function DetailBackRow({ label, onBack }: DetailBackRowProps): ReactNode {
  if (useContext(HeaderShowsWayBack)) return null
  return (
    <div className={css.backRow}>
      <Button variant="ghost" size="sm" icon={<IconChevronLeftOutlineRegular size={16} />} onClick={onBack}>{label}</Button>
    </div>
  )
}
