/**
 * Codex-style execution target pill for the Conversation session header (`Local`, `SSH: <alias>`, or `Cloud Computer`),
 * opening a `<MenuSurface>` dropdown for 1-click target switching, opening the live workstation tab,
 * and connecting to an SSH remote host via {@link SshProfileModal}.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/EnvironmentTargetPill
 */

import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Cloud, Globe, Laptop, Monitor, Plus } from 'lucide-react'
import { MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ExecutionTargetSummary } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import { SshProfileModal, type EnvironmentTranslate } from './SshProfileModal.tsx'
import type { SshProfilesRemote } from './ssh-profiles.ts'
import css from './environment-view.module.css'

/** Values injected per Session into {@link EnvironmentTargetPill}. */
export interface EnvironmentTargetPillInjected {
  /** Per-Session environment view model. */
  readonly model: EnvironmentViewModel
  /** Optional `sshProfiles` Remote adapter resolved from the Client context. */
  readonly sshProfiles?: SshProfilesRemote | undefined
  /** Opens the right-sidebar live workstation Environment tab for this Session. */
  readonly onOpenWorkstation: () => void
  /** Updates the shared SSH Profile Manager modal open state when provided. */
  readonly setSshModalOpen?: ((open: boolean) => void) | undefined
  /** Reactive observables bound to hooks by the slot engine. */
  readonly hooks: {
    /** Reactive environment view state. */
    readonly view: HostObservable<EnvironmentViewState>
    /** Optional shared SSH modal open flag driven by command palette shortcuts. */
    readonly sshModalOpen?: HostObservable<boolean> | undefined
  }
}

/** Props of {@link EnvironmentTargetPill}. */
export interface EnvironmentTargetPillProps {
  /** Session identifier supplied by the session-scoped slot runtime. */
  readonly sessionId: SessionId
  /** Per-Session environment view model. */
  readonly model: EnvironmentViewModel
  /** Optional `sshProfiles` Remote adapter resolved from the Client context. */
  readonly sshProfiles?: SshProfilesRemote | undefined
  /** Opens the right-sidebar live workstation Environment tab. */
  readonly onOpenWorkstation: () => void
  /** Reactive selector over {@link EnvironmentViewState}. */
  readonly useView: <Selected>(selector: (state: EnvironmentViewState) => Selected) => Selected
  /** Optional reactive selector over the shared SSH modal open flag. */
  readonly useSshModalOpen?: (<Selected>(selector: (open: boolean) => Selected) => Selected) | undefined
  /** Optional setter for the shared SSH modal open flag. */
  readonly setSshModalOpen?: ((open: boolean) => void) | undefined
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

function targetDisplayLabel(target: ExecutionTargetSummary | undefined, t: EnvironmentTranslate): string {
  if (target === undefined || target.kind === 'host') return t('targetPill.host')
  if (target.kind === 'ssh') return t('targetPill.ssh', { alias: target.label || t('targets.ssh') })
  return t('targetPill.container')
}

function TargetIcon({ kind }: { readonly kind: ExecutionTargetSummary['kind'] | undefined }): ReactNode {
  if (kind === 'ssh') return <Globe size={13} aria-hidden="true" />
  if (kind === 'container') return <Cloud size={13} aria-hidden="true" />
  return <Laptop size={13} aria-hidden="true" />
}

/**
 * Render the Session header execution-target pill with `<MenuSurface>` dropdown and SSH Profile Manager modal.
 * @param props - session id, environment view model, SSH remote adapter, workstation opener, and locale translator.
 * @returns interactive target pill button, dropdown menu, and SSH modal.
 */
export function EnvironmentTargetPill(props: EnvironmentTargetPillProps): ReactNode {
  const { sessionId, model, sshProfiles, onOpenWorkstation, useView, useSshModalOpen, setSshModalOpen, t } = props
  const state = useView(value => value)
  const sharedModalOpen = useSshModalOpen?.(value => value)
  const [localModalOpen, setLocalModalOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  const sshOpen = sharedModalOpen ?? localModalOpen
  const setSshOpen = (next: boolean): void => {
    if (setSshModalOpen !== undefined) setSshModalOpen(next)
    else setLocalModalOpen(next)
  }

  useEffect(() => {
    if (state.controlPlane === undefined) void model.refreshControlPlane()
  }, [model, state.controlPlane])

  const targets = state.controlPlane?.targets ?? []
  const activeTarget = targets.find(target => target.active)
  const activeKind = activeTarget?.kind
    ?? (state.status?.environment?.provider === 'ssh'
      ? 'ssh'
      : state.status?.environment !== null && state.status?.environment !== undefined && state.status.environment.provider !== 'host'
        ? 'container'
        : 'host')

  const handleConnectProfile = async (profileId: string): Promise<void> => {
    if (sshProfiles?.bindSession !== undefined) {
      await sshProfiles.bindSession(sessionId, profileId)
      await model.refreshControlPlane()
      model.reload()
      return
    }
    await model.switchTarget(`ssh:${profileId}`)
  }

  return (
    <div className={css.targetPillWrap} data-environment-target-pill-wrap="">
      <button
        type="button"
        className={css.targetPillButton}
        aria-label={t('targetPill.aria')}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        data-environment-target-pill=""
        data-target-kind={activeKind}
        onClick={() => {
          setMenuOpen(prev => !prev)
          void model.refreshControlPlane()
        }}
      >
        <TargetIcon kind={activeKind} />
        <span className={css.targetPillLabel}>{targetDisplayLabel(activeTarget, t)}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {menuOpen && (
        <MenuSurface
          className={css.targetPillMenu}
          role="menu"
          compact
          data-environment-target-menu=""
        >
          {targets.map(target => (
            <button
              key={target.id}
              type="button"
              role="menuitem"
              className={css.menuItem}
              disabled={state.controlBusy}
              data-target-menu-id={target.id}
              onClick={() => {
                setMenuOpen(false)
                if (!target.active) void model.switchTarget(target.id)
              }}
            >
              <span className={css.targetPillMenuLead}>
                <span className={css.targetDot} data-health={target.health} aria-hidden="true" />
                <TargetIcon kind={target.kind} />
                <span>{targetDisplayLabel(target, t)}</span>
              </span>
              {target.active && <Check size={13} aria-hidden="true" />}
            </button>
          ))}
          <div className={css.menuDivider} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            onClick={() => {
              setMenuOpen(false)
              onOpenWorkstation()
            }}
          >
            <span className={css.targetPillMenuLead}>
              <Monitor size={13} aria-hidden="true" />
              <span>{t('targetPill.openWorkstation')}</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-target-connect-ssh=""
            onClick={() => {
              setMenuOpen(false)
              setSshOpen(true)
            }}
          >
            <span className={css.targetPillMenuLead}>
              <Plus size={13} aria-hidden="true" />
              <span>{t('targetPill.connectSsh')}</span>
            </span>
          </button>
        </MenuSurface>
      )}
      <SshProfileModal
        open={sshOpen}
        onClose={() => { setSshOpen(false) }}
        sshProfiles={sshProfiles}
        onChanged={() => { void model.refreshControlPlane() }}
        onConnectProfile={handleConnectProfile}
        t={t}
      />
    </div>
  )
}
