/**
 * Collapsed `'chip'` posture of the 3-size Computer Dock (`DK-1`).
 * Emits zero background screenshot or screencast polling while collapsed and opens `'docked'` mode on click.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/DockChip
 */

import type { ReactNode } from 'react'
import { Monitor } from 'lucide-react'
import type { DeskItem, DeskSignInState, DeskThumbnailFrame } from '../types.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'
import css from './environment-view.module.css'

/** Props of {@link DockChip}. */
export interface DockChipProps {
  /** Active desk metadata if available. */
  readonly activeDesk?: DeskItem | undefined
  /** Active BT-2 sign-in state if waiting on the person. */
  readonly signIn?: DeskSignInState | undefined
  /** Last cached thumbnail shown passively without polling. */
  readonly thumbnail?: DeskThumbnailFrame | undefined
  /** Expands the dock from `'chip'` to `'docked'`. */
  readonly onOpenDock: () => void
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

/**
 * Render the compact collapsed Computer Dock chip (`DK-1`) with zero background polling.
 * @param props - Active desk, sign-in state, passive cached thumbnail, open callback, and translator.
 * @returns Compact interactive chip button.
 */
export function DockChip(props: DockChipProps): ReactNode {
  const { activeDesk, signIn, thumbnail, onOpenDock, t } = props
  const needsSignIn = signIn?.active === true
  const statusKey = needsSignIn
    ? 'dockSize.chipStatusSignIn'
    : activeDesk?.runState === 'working'
      ? 'dockSize.chipStatusLive'
      : 'dockSize.chipStatusIdle'
  const label = activeDesk === undefined
    ? t('strip.thisComputer')
    : activeDesk.place === 'mine'
      ? t('strip.thisComputer')
      : activeDesk.label

  return (
    <button
      type="button"
      className={css.dockChip}
      aria-label={t('dockSize.chipAria')}
      data-computer-dock-chip=""
      data-signin={needsSignIn ? '' : undefined}
      onClick={onOpenDock}
    >
      {thumbnail !== undefined ? (
        <img
          className={css.dockChipThumb}
          src={`data:${thumbnail.mimeType};base64,${thumbnail.data}`}
          width={28}
          height={18}
          alt=""
          aria-hidden="true"
        />
      ) : (
        <Monitor size={13} aria-hidden="true" />
      )}
      <span className={css.dockChipLabel}>{label}</span>
      <span className={css.dockChipStatus} data-status={needsSignIn ? 'signin' : activeDesk?.runState ?? 'idle'}>
        {t(statusKey)}
      </span>
    </button>
  )
}
