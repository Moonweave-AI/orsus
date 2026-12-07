/** Saved activity views use the Space owner's authorization and timeline. */

import type { ReactNode } from 'react'
import type { PropsLocale, PropsRenderSlots } from '@moonweaveai/cantilune-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/cantilune-client-ui-space/client'
import type { ACTIVITY_NS } from './locales.ts'
import { activitySettings } from './model.ts'

/** Selected view and the Space owner's permission-filtered activity renderer. */
export type ActivityViewProps = Pick<SpaceViewOwnerProps, 'view' | 'activity' | 'onOpen'>
  & PropsLocale<typeof ACTIVITY_NS> & PropsRenderSlots<'space.activity.timeline'>

/**
 * Apply the selected saved view's filters to the Space activity timeline.
 * @param props - selected view, locale and authorized timeline renderer.
 * @returns the filtered timeline or a notice when it cannot be opened.
 */
export function ActivityView({ view, activity, onOpen, renderSlot, t }: ActivityViewProps): ReactNode {
  const filters = activitySettings(view.config)
  if (filters === null) return <p role="status">{t('activity.invalidFilters')}</p>
  const unavailable = <p role="status">{t('activity.unavailable')}</p>
  if (activity === undefined) return unavailable
  return renderSlot('space.activity.timeline', { ...activity, filters, viewId: view.id, openPage: onOpen }, { fallback: unavailable })
}
