/**
 * Codex-style portaled searchable execution environment picker pill for both the Conversation session header
 * and the Conversation composer toolbar (`Local`, `Cloud / Auto`, `Virtual Desktop`, and `SSH Remote Hosts`),
 * rendered via `createPortal` + `<MenuSurface>` + `useAnchoredPosition` so `.titleDeck` overflow clipping
 * and Electron `-webkit-app-region: drag` never clip or block clicks.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/EnvironmentTargetPill
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Cloud, Globe, Laptop, Monitor, Plus, Search, Sparkles } from 'lucide-react'
import { MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ExecutionTargetSummary } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import { DockChip } from './DockChip.tsx'
import { SshProfileModal, type EnvironmentTranslate } from './SshProfileModal.tsx'
import type { SshProfilesRemote } from './ssh-profiles.ts'
import css from './environment-view.module.css'

/** Where this pill is mounted (`header` opens downward aligned end; `composer` opens upward aligned start). */
export type EnvironmentTargetPillPlacement = 'header' | 'composer'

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
  /** Placement context controlling popover direction and alignment. */
  readonly placement?: EnvironmentTargetPillPlacement | undefined
  /** Whether this instance renders the shared {@link SshProfileModal}; defaults to `true`. */
  readonly renderModal?: boolean | undefined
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
  /** Placement context controlling popover direction and alignment. */
  readonly placement?: EnvironmentTargetPillPlacement | undefined
  /** Whether this instance renders the shared {@link SshProfileModal}; defaults to `true`. */
  readonly renderModal?: boolean | undefined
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

function matchesSearch(query: string, ...fields: readonly (string | undefined)[]): boolean {
  if (query === '') return true
  const lower = query.toLowerCase()
  return fields.some(field => field !== undefined && field.toLowerCase().includes(lower))
}

function formatTargetSub(target: ExecutionTargetSummary): string | undefined {
  const parts: string[] = []
  if (target.os !== undefined && target.os !== '') parts.push(target.os)
  if (target.latencyMs !== undefined) parts.push(`${target.latencyMs}ms`)
  if (target.memoryMiB !== undefined) parts.push(`${target.memoryMiB}MB`)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/**
 * Render the portaled searchable Codex-style execution environment picker pill (`Local`, `Cloud`, `SSH`)
 * with `<MenuSurface>` material and {@link SshProfileModal}.
 * @param props - session id, environment view model, SSH remote adapter, workstation opener, placement, and translator.
 * @returns interactive target pill button, portaled searchable menu, and optional SSH modal.
 */
export function EnvironmentTargetPill(props: EnvironmentTargetPillProps): ReactNode {
  const {
    sessionId,
    model,
    sshProfiles,
    onOpenWorkstation,
    placement = 'header',
    renderModal = true,
    useView,
    useSshModalOpen,
    setSshModalOpen,
    t,
  } = props
  const state = useView(value => value)
  const sharedModalOpen = useSshModalOpen?.(value => value)
  const [localModalOpen, setLocalModalOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const sshOpen = sharedModalOpen ?? localModalOpen
  const setSshOpen = (next: boolean): void => {
    if (setSshModalOpen !== undefined) setSshModalOpen(next)
    else setLocalModalOpen(next)
  }

  useDismissOnOutsidePointer(rootRef, menuOpen, setMenuOpen, menuRef)
  const position = useAnchoredPosition({
    open: menuOpen,
    anchorRef: buttonRef,
    panelRef: menuRef,
    side: placement === 'composer' ? 'top' : 'bottom',
    align: placement === 'composer' ? 'start' : 'end',
    gap: 6,
    margin: 12,
  })

  useEffect(() => {
    if (!menuOpen) {
      setSearchQuery('')
      return undefined
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        buttonRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [menuOpen])

  const targets = state.controlPlane?.targets ?? []
  const activeTarget = targets.find(target => target.active)
  const activeKind: ExecutionTargetSummary['kind'] = activeTarget?.kind
    ?? (state.status?.environment?.provider === 'ssh'
      ? 'ssh'
      : state.status?.environment !== null && state.status?.environment !== undefined && state.status.environment.provider !== 'host'
        ? 'container'
        : 'host')

  const hostTarget = targets.find(target => target.kind === 'host')
  const containerTargets = useMemo(() => targets.filter(target => target.kind === 'container'), [targets])
  const sshTargets = useMemo(() => targets.filter(target => target.kind === 'ssh'), [targets])

  const query = searchQuery.trim()
  const showLocalSection = matchesSearch(query, t('targetPill.host'), t('targetPill.hostDetail'), 'local', 'host')
  const showAutoItem = matchesSearch(query, t('targetPill.auto'), t('targetPill.autoDetail'), 'auto', 'cloud')
  const filteredContainers = useMemo(() => {
    if (containerTargets.length === 0) {
      return matchesSearch(query, t('targetPill.virtualDesktop'), t('targetPill.container'), 'docker', 'container', 'virtual desktop')
        ? [{
          id: 'container:own',
          kind: 'container' as const,
          label: t('targetPill.virtualDesktop'),
          provider: 'docker',
          active: activeKind === 'container',
          state: state.controlPlane?.dockerRunning === false ? 'unavailable' : 'suspended',
          health: state.controlPlane?.dockerRunning === false ? 'offline' as const : 'healthy' as const,
        }]
        : []
    }
    return containerTargets.filter(target =>
      matchesSearch(query, target.label, t('targetPill.virtualDesktop'), t('targetPill.container'), target.provider, 'docker', 'container'))
  }, [activeKind, containerTargets, query, state.controlPlane?.dockerRunning, t])
  const filteredSsh = useMemo(
    () => sshTargets.filter(target => matchesSearch(query, target.label, target.os, 'ssh', 'remote')),
    [query, sshTargets],
  )
  const showCloudSection = showAutoItem || filteredContainers.length > 0
  const hasAnyMatches = showLocalSection || showCloudSection || filteredSsh.length > 0

  const handleConnectProfile = async (profileId: string): Promise<void> => {
    if (sshProfiles?.bindSession !== undefined) {
      await sshProfiles.bindSession(sessionId, profileId)
      await model.refreshControlPlane(true)
      model.reload()
      return
    }
    await model.switchTarget(`ssh:${profileId}`)
  }

  const selectTarget = (targetId: string, alreadyActive: boolean): void => {
    setMenuOpen(false)
    if (!alreadyActive) void model.switchTarget(targetId)
  }

  const menuNode = menuOpen && typeof document !== 'undefined'
    ? createPortal(
      <MenuSurface
        ref={menuRef}
        className={css.targetPillMenu}
        style={position ?? { left: 12, top: 48, visibility: 'hidden' }}
        role="menu"
        compact
        data-environment-target-menu=""
        data-device-picker-menu="true"
        data-placement={placement}
      >
        <div className={css.targetPillSearchWrap}>
          <Search size={13} className={css.targetPillSearchIcon} aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className={css.targetPillSearchInput}
            aria-label={t('targetPill.searchPlaceholder')}
            placeholder={t('targetPill.searchPlaceholder')}
            value={searchQuery}
            onChange={(event) => { setSearchQuery(event.target.value) }}
          />
        </div>
        <div className={css.targetPillScroll}>
          {showLocalSection && (
            <>
              <div className={css.targetPillSection} role="presentation">{t('targetPill.section.local')}</div>
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                disabled={state.controlBusy}
                data-target-menu-id={hostTarget?.id ?? 'host'}
                onClick={() => { selectTarget(hostTarget?.id ?? 'host', activeKind === 'host') }}
              >
                <span className={css.targetPillMenuLead}>
                  <span className={css.targetDot} data-health="healthy" aria-hidden="true" />
                  <Laptop size={13} aria-hidden="true" />
                  <span className={css.targetPillMenuCopy}>
                    <span className={css.targetPillMenuTitle}>{t('targetPill.host')}</span>
                    <span className={css.targetPillMenuSub}>{t('targetPill.hostDetail')}</span>
                  </span>
                </span>
                {activeKind === 'host' && <Check size={13} aria-hidden="true" />}
              </button>
            </>
          )}
          {showCloudSection && (
            <>
              <div className={css.targetPillSection} role="presentation">{t('targetPill.section.cloud')}</div>
              {showAutoItem && (
                <button
                  type="button"
                  role="menuitem"
                  className={css.menuItem}
                  disabled={state.controlBusy}
                  data-target-menu-id="container:auto"
                  onClick={() => { selectTarget('container:auto', false) }}
                >
                  <span className={css.targetPillMenuLead}>
                    <Sparkles size={13} aria-hidden="true" />
                    <span className={css.targetPillMenuCopy}>
                      <span className={css.targetPillMenuTitle}>{t('targetPill.auto')}</span>
                      <span className={css.targetPillMenuSub}>{t('targetPill.autoDetail')}</span>
                    </span>
                  </span>
                </button>
              )}
              {filteredContainers.map((target) => {
                const sub = formatTargetSub(target)
                return (
                  <button
                    key={target.id}
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    disabled={state.controlBusy}
                    data-target-menu-id={target.id}
                    onClick={() => { selectTarget(target.id, target.active) }}
                  >
                    <span className={css.targetPillMenuLead}>
                      <span className={css.targetDot} data-health={target.health} aria-hidden="true" />
                      <Cloud size={13} aria-hidden="true" />
                      <span className={css.targetPillMenuCopy}>
                        <span className={css.targetPillMenuTitle}>
                          {target.id === 'container:own' ? t('targetPill.virtualDesktop') : (target.label || t('targetPill.virtualDesktop'))}
                        </span>
                        {sub !== undefined && <span className={css.targetPillMenuSub}>{sub}</span>}
                      </span>
                    </span>
                    {target.active && <Check size={13} aria-hidden="true" />}
                  </button>
                )
              })}
            </>
          )}
          {filteredSsh.length > 0 && (
            <>
              <div className={css.targetPillSection} role="presentation">{t('targetPill.section.ssh')}</div>
              {filteredSsh.map((target) => {
                const sub = formatTargetSub(target)
                return (
                  <button
                    key={target.id}
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    disabled={state.controlBusy}
                    data-target-menu-id={target.id}
                    onClick={() => { selectTarget(target.id, target.active) }}
                  >
                    <span className={css.targetPillMenuLead}>
                      <span className={css.targetDot} data-health={target.health} aria-hidden="true" />
                      <Globe size={13} aria-hidden="true" />
                      <span className={css.targetPillMenuCopy}>
                        <span className={css.targetPillMenuTitle}>{target.label || t('targets.ssh')}</span>
                        {sub !== undefined && <span className={css.targetPillMenuSub}>{sub}</span>}
                      </span>
                    </span>
                    {target.active && <Check size={13} aria-hidden="true" />}
                  </button>
                )
              })}
            </>
          )}
          {!hasAnyMatches && (
            <p className={css.targetPillEmpty}>{t('targetPill.noMatches')}</p>
          )}
        </div>
        <div className={css.menuDivider} role="separator" />
        <div className={css.targetPillFooter}>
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
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            disabled={state.controlBusy}
            data-target-new-container=""
            onClick={() => { selectTarget('container:own', false) }}
          >
            <span className={css.targetPillMenuLead}>
              <Plus size={13} aria-hidden="true" />
              <span>{t('targetPill.newContainer')}</span>
            </span>
          </button>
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
        </div>
      </MenuSurface>,
      document.body,
    )
    : null

  const activeDesk = state.desks?.desks.find(item => item.id === (state.activeDeskId ?? state.desks?.activeDeskId))

  return (
    <div ref={rootRef} className={css.targetPillWrap} data-environment-target-pill-wrap="" data-device-picker="true">
      {placement === 'header' && state.dockSize === 'chip' && (
        <DockChip
          activeDesk={activeDesk}
          signIn={state.signIn}
          thumbnail={activeDesk === undefined ? undefined : state.thumbnails[activeDesk.id] ?? activeDesk.thumbnail}
          onOpenDock={() => {
            model.setDockSize('docked')
            onOpenWorkstation()
          }}
          t={t}
        />
      )}
      <button
        ref={buttonRef}
        type="button"
        className={css.targetPillButton}
        aria-label={t('targetPill.aria')}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        data-environment-target-pill=""
        data-target-kind={activeKind}
        data-placement={placement}
        onClick={() => {
          const next = !menuOpen
          setMenuOpen(next)
          if (next) void model.refreshControlPlane()
        }}
      >
        <TargetIcon kind={activeKind} />
        <span className={css.targetPillLabel}>{targetDisplayLabel(activeTarget, t)}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {menuNode}
      {renderModal && (
        <SshProfileModal
          open={sshOpen}
          onClose={() => { setSshOpen(false) }}
          sshProfiles={sshProfiles}
          onChanged={() => { void model.refreshControlPlane(true) }}
          onConnectProfile={handleConnectProfile}
          t={t}
        />
      )}
    </div>
  )
}
