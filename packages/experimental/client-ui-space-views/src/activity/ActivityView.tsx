/** Saved activity views use the Space owner's authorization and timeline. */

import type { ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/dsh-client-ui-space/client'
import type { ACTIVITY_NS } from './locales.ts'
import { activitySettings } from './model.ts'

/** Selected view and the Space owner's permission-filtered activity renderer. */
export type ActivityViewProps = Pick<SpaceViewOwnerProps, 'view' | 'renderActivity'> & PropsLocale<typeof ACTIVITY_NS>

/**
 * Apply the selected saved view's filters to the Space activity timeline.
 * @param props - selected view, locale and authorized timeline renderer.
 * @returns the filtered timeline or a notice when it cannot be opened.
 */
export function ActivityView({ view, renderActivity, t }: ActivityViewProps): ReactNode {
  const filters = activitySettings(view.config)
  if (filters === null) return <p role="status">{t('activity.invalidFilters')}</p>
  if (renderActivity === undefined) return <p role="status">{t('activity.unavailable')}</p>
  return renderActivity(filters)
}
