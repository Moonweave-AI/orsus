/** Full page of an expanded organization drawer. */

import type { ReactNode } from 'react'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { HostObservable, InjectFace } from '@moonweaveai/dsh-client-ui-slots'
import { OrgDrawer } from './drawers/OrgDrawer.tsx'
import type { OrgDrawerProps } from './drawers/shared.tsx'

/** The expanded drawer's identity, absent before any expansion. */
export type OrgDetailInjected = InjectFace<{ hooks: { orgSelection: HostObservable<PeekId | null> } }>

/**
 * Show the drawer the user expanded.
 * @param props - drawer services and the expanded identity.
 * @returns the drawer as a page.
 */
export function OrgDetailPage({ useOrgSelection, ...props }: OrgDrawerProps & OrgDetailInjected): ReactNode {
  const id = useOrgSelection(value => value)
  return id === null ? <p role="status">{props.t('drawer.missing')}</p> : <OrgDrawer {...props} id={id} />
}
