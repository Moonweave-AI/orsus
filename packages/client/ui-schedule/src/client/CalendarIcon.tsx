/** Calendar glyph for the date row's picker trigger. */
import type { ReactNode } from 'react'
import { conceptIcons } from '@moonweaveai/orsus-client-ui-primitives'

/** Inputs of the calendar glyph, matching the product icon set's props. */
export interface CalendarIconProps {
  /** Extra class for layout placement; color rides currentColor. */
  readonly className?: string | undefined
}

/**
 * Render the 14px product calendar outline for the Date row's trigger.
 * @param props - extra class for layout placement.
 * @returns the decorative glyph.
 */
export function IconCalendarOutlineRegular({ className }: CalendarIconProps): ReactNode {
  return <conceptIcons.calendar size={14} {...(className === undefined ? {} : { className })} />
}
