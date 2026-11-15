/** Mount the organization chart within the current verified Space lease. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { createElement, useSyncExternalStore, type ReactElement } from 'react'
import { OrgChart, type OrgChartProps } from './OrgChart.tsx'

/** Props for the lease-owned chart registration. */
export interface MemberChartProps extends OrgChartProps {
  /** Observable current Space member access. */
  readonly memberAccess: Context['uiSpaceMemberAccess']
}

/**
 * Withdraw protected chart state on member or access replacement.
 * @param props - injected organization chart services and Space member lease.
 * @returns current chart or the localized sign-in status.
 */
export function MemberChart(props: MemberChartProps): ReactElement {
  const { memberAccess } = props
  const access = useSyncExternalStore(memberAccess.subscribe, memberAccess.getSnapshot)
  if (access.signal === undefined || access.signal.aborted) {
    return createElement('p', { role: 'status' }, props.t('error.unauthenticated'))
  }
  return createElement(OrgChart, { ...props, accessSignal: access.signal, key: access.revision })
}
