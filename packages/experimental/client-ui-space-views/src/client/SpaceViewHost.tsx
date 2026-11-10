import type { ReactNode } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { NS } from './locales.ts'
import { ViewInstallNotice } from './ViewInstallNotice.tsx'

/** Full props of the occupant of `space.database.view`. */
export type SpaceViewHostProps =
  PropsRuntime<'space.database.view'> & PropsLocale<typeof NS> & PropsRenderSlots<'space.view'>

/**
 * Render the selected saved view through the renderer registered for its kind.
 * @param props - the selected view and database data, the translator, and the child slot renderer.
 * @returns the registered renderer's output, or an install notice when the kind has no renderer.
 */
export function SpaceViewHost({ renderSlot, t, view, properties, rows, values, onOpen, renderActivity }: SpaceViewHostProps): ReactNode {
  return renderSlot('space.view', { view, properties, rows, values, onOpen, renderActivity }, {
    entryKey: view.kind,
    fallback: <ViewInstallNotice t={t} />,
  })
}
