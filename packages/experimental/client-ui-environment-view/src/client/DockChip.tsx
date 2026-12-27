/**
 * Collapsed `'chip'` posture of the 3-size Computer Dock (`DK-1`).
 * Emits zero background screenshot or screencast polling while collapsed and opens `'docked'` mode on click.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/DockChip
 */

import { ActivityGlyph, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { useEffect, type ReactNode } from 'react'
import { Monitor } from 'lucide-react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { DeskItem, DeskSignInState, DeskThumbnailFrame } from '../types.ts'
import { deskStateKey } from './DeskStrip.tsx'
import { deskTitle } from './desk-title.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import type { EnvironmentViewKey, NS } from './locales.ts'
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
  const runState = activeDesk?.runState ?? 'idle'
  const statusKey = needsSignIn
    ? 'dockSize.chipStatusSignIn'
    : runState === 'working'
      ? 'dockSize.chipStatusLive'
      : runState === 'idle' ? 'dockSize.chipStatusIdle' : deskStateKey(runState)
  const activity = needsSignIn || runState === 'asking' || runState === 'signin'
    ? 'needsYou'
    : runState === 'working' ? 'thinking' : runState === 'paused' ? 'paused' : undefined
  const label = activeDesk === undefined ? t('strip.thisComputer') : deskTitle(activeDesk, t)

  return (
    <Button
      variant="secondary"
      size="sm"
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
        <Monitor size={14} aria-hidden="true" />
      )}
      <span className={css.dockChipLabel}>{label}</span>
      <span className={css.dockChipStatus} data-status={needsSignIn ? 'signin' : activeDesk?.runState ?? 'idle'}>
        {activity !== undefined && <ActivityGlyph kind={activity} size={11} />}
        {t(statusKey)}
      </span>
    </Button>
  )
}

/** Values injected per Session into {@link ComputerDockHeaderChip}. */
export interface ComputerDockHeaderChipInjected {
  /** Per-session Environment view model. */
  readonly model: EnvironmentViewModel
  /** Opens and restores the docked Computer Dock in the right sidebar. */
  readonly onOpenDock: () => void
  /** Reactive view state hook. */
  /** Show the Dock the first time a Session that operates a computer is in view. */
  readonly onComputerSession: (surface: 'browser' | 'desktop') => void
  readonly hooks: {
    readonly view: HostObservable<EnvironmentViewState>
    /** Whether the latest computer operation drove the Agent's browser tab. */
    readonly operatesTab: HostObservable<boolean>
    /** Whether the latest computer operation drove a desktop. */
    readonly operatesDesktop: HostObservable<boolean>
  }
}

/** Props of {@link ComputerDockHeaderChip}. */
export type ComputerDockHeaderChipProps =
  & PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS>
  & InjectFace<ComputerDockHeaderChipInjected>

/**
 * Conversation header chip rendered when the Computer Dock is collapsed (`'chip'`) and has desks or an active sign-in handoff.
 * @param props - Slot runtime props, locale translator, per-session model, and dock opener.
 * @returns Compact {@link DockChip} in the header bar, or `null` while expanded/docked or inactive.
 */
export function ComputerDockHeaderChip(props: ComputerDockHeaderChipProps): ReactNode {
  const { onOpenDock, onComputerSession, t } = props
  const state = props.useView(value => value)
  const inTab = props.useOperatesTab(value => value)
  const onDesktop = props.useOperatesDesktop(value => value)
  useEffect(() => {
    if (inTab) onComputerSession('browser')
    else if (onDesktop) onComputerSession('desktop')
  }, [inTab, onDesktop, onComputerSession])
  if (state.dockSize !== 'chip') return null
  if (state.desks === undefined && state.signIn?.active !== true) return null
  const activeDeskId = state.activeDeskId ?? state.desks?.activeDeskId
  const activeDesk = activeDeskId === undefined
    ? state.desks?.desks[0]
    : state.desks?.desks.find(item => item.id === activeDeskId)
  const translate: EnvironmentTranslate = (key: EnvironmentViewKey, params) => t(key, params)
  return (
    <DockChip
      activeDesk={activeDesk}
      signIn={state.signIn}
      thumbnail={activeDesk === undefined ? undefined : state.thumbnails[activeDesk.id] ?? activeDesk.thumbnail}
      onOpenDock={onOpenDock}
      t={translate}
    />
  )
}
