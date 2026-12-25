/** Compact status capsule shared by the Space task workbench. */
import type { ReactNode } from 'react'
import { StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkTone } from './team-view.ts'
import css from './SpaceWorkVisuals.module.css'

/**
 * Render a compact status capsule with a leading state mark.
 * @param props.tone - status tone.
 * @param props.children - localized status text.
 * @returns the chip element.
 */
export function StatusChip({ tone, children }: { readonly tone: WorkTone; readonly children: ReactNode }) {
  return <span className={css.chip} data-tone={tone}><StateDot state={tone} size={8} />{children}</span>
}
