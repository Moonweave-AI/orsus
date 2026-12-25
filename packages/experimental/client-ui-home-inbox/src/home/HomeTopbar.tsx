/**
 * Shell 44px header actions while the Home panel is active: opens the Customize Home sections dialog
 * right beside the shared assistant button in the top-right chrome.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/HomeTopbar
 */

import type { ReactNode } from 'react'
import { IconPersonalizationOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { HomeTranslate } from './model.ts'
import type { HomeView } from './outcome.ts'

/** Props of {@link HomeTopbar}. */
export interface HomeTopbarProps {
  readonly t: HomeTranslate
  readonly panelId: string
  readonly usePanelInfo: SnapshotSelectorHook<{ readonly activePanelId: string | null }>
  readonly useView: SnapshotSelectorHook<HomeView>
  readonly useViewer: SnapshotSelectorHook<boolean>
  readonly onOpenCustomize: () => void
}

/**
 * Render the Customize Home icon button in `shell.topbar` when Home is selected.
 * @param props - panel state, view state, viewer flag, and dialog opener.
 * @returns the icon button, or `null` when another panel is active.
 */
export function HomeTopbar({
  t, panelId, usePanelInfo, useView, useViewer, onOpenCustomize,
}: HomeTopbarProps): ReactNode {
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const ready = useView(v => v.status === 'ready')
  const viewer = useViewer(v => v)
  if (activePanelId !== panelId) return null
  return (
    <kit.IconButton
      icon={IconPersonalizationOutlineRegular}
      label={t('customize')}
      disabled={!ready || viewer}
      onClick={onOpenCustomize}
    />
  )
}
