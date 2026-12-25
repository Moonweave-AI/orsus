/** Device marks of the computer group. */
import type { ReactNode } from 'react'
import {
  IconCloudOutlineRegular, IconGlobeOutlineRegular, IconLaptopOutlineRegular, IconMonitorOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ComputerPlace } from '../tree.ts'

/**
 * Monitor mark of the computer group header.
 * @param props.size - rendered edge in pixels.
 * @returns the icon.
 */
export function ComputerGroupIcon({ size }: { size: number }): ReactNode {
  return <IconMonitorOutlineRegular size={size} />
}

/**
 * Mark of the computer a Session's Agent operates.
 * @param props.place - browser tab, this computer, or the Agent's own computer.
 * @returns the icon.
 */
export function ComputerPlaceIcon({ place }: { place: ComputerPlace }): ReactNode {
  if (place === 'tab') return <IconGlobeOutlineRegular size={14} />
  return place === 'mine' ? <IconLaptopOutlineRegular size={14} /> : <IconCloudOutlineRegular size={14} />
}
