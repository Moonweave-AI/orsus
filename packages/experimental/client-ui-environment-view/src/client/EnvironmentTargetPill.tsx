/** Session execution device picker and SSH profile manager. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Cloud, Globe, Laptop, Plus, Search, SlidersHorizontal,
  SquareTerminal,
} from 'lucide-react'
import {
  MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer, isComposingKey, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { newComputerSource } from '../computer-charter.ts'
import type { DeskListSnapshot, ExecutionTargetSummary } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import { SshProfileModal, type EnvironmentTranslate } from './SshProfileModal.tsx'
import type { SshProfilesRemote } from './ssh-profiles.ts'
import css from './environment-view.module.css'

const noSubscription = (): void => {}

/** Values injected per Session into {@link EnvironmentTargetPill}. */
export interface EnvironmentTargetPillInjected {
  /** Per-Session environment view model. */
  readonly model: EnvironmentViewModel
  /** Optional `sshProfiles` Remote adapter resolved from the Client context. */
  readonly sshProfiles?: SshProfilesRemote | undefined
  /** Opens the right-sidebar live workstation Environment tab for this Session. */
  readonly onOpenWorkstation: () => void
  /** Opens the Environment tab on the agent browser surface. */
  readonly onOpenBrowser?: (() => void) | undefined
  /** True when the Session's latest computer operation ran in its built-in browser tab. */
  readonly operatesBrowserTab?: HostObservable<boolean> | undefined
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
  /** Opens the Environment tab on the agent browser surface. */
  readonly onOpenBrowser?: (() => void) | undefined
  /** True when the Session's latest computer operation ran in its built-in browser tab. */
  readonly operatesBrowserTab?: HostObservable<boolean> | undefined
  /** Content of the Environment tab title; when present the trigger is the title's desktop switcher. */
  readonly title?: ReactNode | undefined
  /** Reactive selector over {@link EnvironmentViewState}. */
  readonly useView: <Selected>(selector: (state: EnvironmentViewState) => Selected) => Selected
  /** Optional reactive selector over the shared SSH modal open flag. */
  readonly useSshModalOpen?: (<Selected>(selector: (open: boolean) => Selected) => Selected) | undefined
  /** Optional setter for the shared SSH modal open flag. */
  readonly setSshModalOpen?: ((open: boolean) => void) | undefined
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

function targetDisplayLabel(target: ExecutionTargetSummary, t: EnvironmentTranslate): string {
  if (target.kind === 'host') return t('targetPill.host')
  if (target.kind === 'ssh') return t('targetPill.ssh', { alias: target.label || t('targets.ssh') })
  return t('targetPill.container')
}

function TargetIcon({ kind, size = 16 }: {
  readonly kind: ExecutionTargetSummary['kind'] | 'tab' | undefined
  readonly size?: number
}): ReactNode {
  if (kind === 'tab') return <Globe size={size} aria-hidden="true" />
  if (kind === 'ssh') return <SquareTerminal size={size} aria-hidden="true" />
  if (kind === 'container') return <Cloud size={size} aria-hidden="true" />
  return <Laptop size={size} aria-hidden="true" />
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

type DeviceGroup = 'agent' | 'ssh'
type DevicePage = DeviceGroup | 'newAgent' | 'newSsh'

/** Width of the side list plus its gap, needed beside the menu to open it there. */
const SIDE_LIST_ROOM_PX = 242
const SIDE_LIST_GAP_PX = 5
/** Pointer travel below which a press on the tab title opens the menu; further travel drags the tab. */
const TITLE_PRESS_SLOP_PX = 4
const SSH_ALIAS = /^[a-z0-9][a-z0-9._-]{0,48}$/i

/**
 * Render the composer's device selector and SSH profile manager.
 * @param props - Session target state, SSH profile actions, workstation opener, and localized labels.
 * @returns Picker trigger, portaled device menu, and SSH profile modal.
 */
export function EnvironmentTargetPill({
  sessionId, model, sshProfiles, onOpenWorkstation, onOpenBrowser, title, useView, useSshModalOpen, setSshModalOpen, operatesBrowserTab, t,
}: EnvironmentTargetPillProps): ReactNode {
  const state = useView(value => value)
  const sharedModalOpen = useSshModalOpen?.(value => value)
  const [localModalOpen, setLocalModalOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [page, setPage] = useState<DevicePage | null>(null)
  const [side, setSide] = useState<'left' | 'right' | null>(null)
  const [sideAt, setSideAt] = useState({ top: 0, left: 0 })
  const [alias, setAlias] = useState('')
  const [aliasError, setAliasError] = useState<string | undefined>(undefined)
  const [adding, setAdding] = useState(false)
  // The Agent whose computer is being created; a container needs several seconds to start.
  const [giving, setGiving] = useState<string | undefined>(undefined)
  const group: DeviceGroup | null = page === 'newAgent' ? 'agent' : page === 'newSsh' ? 'ssh' : page
  const subRef = useRef<HTMLDivElement>(null)
  const takeFocus = useRef(false)
  const [searchQuery, setSearchQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const returnGroup = useRef<DeviceGroup | null>(null)
  const menuId = useId()

  const sshOpen = sharedModalOpen ?? localModalOpen
  const setSshOpen = (next: boolean): void => {
    if (setSshModalOpen !== undefined) setSshModalOpen(next)
    else setLocalModalOpen(next)
  }

  const closeMenu = (): void => {
    setMenuOpen(false)
    setPage(null)
    setSearchQuery('')
    setAlias('')
    setAliasError(undefined)
    returnGroup.current = null
  }
  const closeAndFocus = (): void => {
    closeMenu()
    buttonRef.current?.focus()
  }

  const menuOpenRef = useRef(menuOpen)
  menuOpenRef.current = menuOpen
  const toggleMenu = (): void => {
    if (menuOpenRef.current) closeMenu()
    else {
      setMenuOpen(true)
      setAliasError(undefined)
      void model.refreshControlPlane()
      void model.refreshDesks()
    }
  }

  useDismissOnOutsidePointer(rootRef, menuOpen, closeMenu, menuRef)
  const position = useAnchoredPosition({
    open: menuOpen,
    anchorRef: buttonRef,
    panelRef: menuRef,
    side: title === undefined ? 'top' : 'bottom',
    align: 'start',
    gap: 6,
    margin: 12,
  })

  const positioned = position !== null
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menuOpen || !positioned || menu === null) return
    const rect = menu.getBoundingClientRect()
    setSide(window.innerWidth - rect.right >= SIDE_LIST_ROOM_PX ? 'right' : rect.left >= SIDE_LIST_ROOM_PX ? 'left' : null)
  }, [menuOpen, positioned])
  useLayoutEffect(() => {
    const menu = menuRef.current
    const sub = subRef.current
    if (side === null || group === null || menu === null || sub === null) return
    const row = menu.querySelector<HTMLElement>(`[data-device-group="${group}"]`)
    const rect = menu.getBoundingClientRect()
    const rowTop = (row?.getBoundingClientRect().top ?? rect.top) - 6
    // Viewport coordinates: a fixed list beside the menu adds no overflow to it.
    const top = Math.max(8, Math.min(rowTop, window.innerHeight - sub.offsetHeight - 8))
    const left = side === 'right' ? rect.right + SIDE_LIST_GAP_PX : rect.left - SIDE_LIST_GAP_PX - sub.offsetWidth
    setSideAt(current => current.top === top && current.left === left ? current : { top, left })
    // The list is measured again after every render: an error or a new row changes its height.
  })
  useLayoutEffect(() => {
    if (!menuOpen || !positioned) return
    if (page !== null) {
      if (takeFocus.current) subRef.current?.querySelector<HTMLElement>('input,button[role="menuitem"]:enabled')?.focus()
    } else {
      const categoryButton = returnGroup.current === null ? null
        : menuRef.current?.querySelector<HTMLButtonElement>(`[data-device-group="${returnGroup.current}"]`)
      const nextFocus = categoryButton ?? searchInputRef.current
      nextFocus?.focus()
      returnGroup.current = null
    }
    takeFocus.current = false
  }, [menuOpen, page, positioned])

  const openPage = (next: DevicePage, focus: boolean): void => {
    takeFocus.current = focus
    if (next === 'agent' || next === 'ssh') returnGroup.current = next
    setPage(next)
  }
  const back = (): void => {
    if (page === 'newAgent' || page === 'newSsh') {
      openPage(page === 'newAgent' ? 'agent' : 'ssh', true)
      return
    }
    returnGroup.current = group
    setPage(null)
    if (side !== null) menuRef.current?.querySelector<HTMLButtonElement>(`[data-device-group="${group}"]`)?.focus()
  }

  const targets = state.controlPlane?.targets ?? []
  const activeTarget = targets.find(target => target.active)
  const environment = state.status?.environment
  const activeKind = activeTarget?.kind
    ?? (environment?.provider === 'ssh' ? 'ssh' : environment != null && environment.provider !== 'host' ? 'container' : 'host')
  // The recorded place keeps the answer while no live tab is attached.
  const operatedTab = useSyncExternalStore(
    useCallback((changed: () => void) => operatesBrowserTab?.subscribe(changed) ?? noSubscription, [operatesBrowserTab]),
    () => operatesBrowserTab?.getSnapshot() === true)
  const inBrowserTab = activeKind === 'host' && (state.browserMeta?.agentTab !== undefined || operatedTab)
    && !(state.previewOnly === true && state.activeDeskId === 'mine')
  // The label names the bound Agent computer, which only the desk list carries.
  useEffect(() => {
    if (activeKind === 'container' || inBrowserTab) void model.refreshDesks()
  }, [model, activeKind, activeTarget?.id, inBrowserTab])
  const desks = state.desks
  const agentLabel = t('targetPill.container')
  const sshLabel = t('targetPill.section.ssh')
  const localLabel = t('targetPill.host')
  const boundAgent = activeKind !== 'container' ? undefined
    : state.desks?.desks.find(desk => desk.place === 'own' && desk.activeSessionId === sessionId)?.agentName
  const activeLabel = inBrowserTab ? t('surface.browser')
    : boundAgent !== undefined ? boundAgent
      : activeTarget === undefined
        ? activeKind === 'container' ? agentLabel : activeKind === 'ssh' ? sshLabel : localLabel
        : targetDisplayLabel(activeTarget, t)
  const hostTarget = targets.find(target => target.kind === 'host')
  const containerTargets = targets.filter(target => target.kind === 'container' && target.id !== 'container:own')
  const sshTargets = targets.filter(target => target.kind === 'ssh')
  const query = searchQuery.trim()
  const filteredContainers = containerTargets.filter(target => matchesSearch(query, target.label, agentLabel))
  const filteredSsh = sshTargets.filter(target => matchesSearch(query, target.label, target.os, sshLabel))
  const showLocal = matchesSearch(query, t('targetPill.local'), localLabel, 'local', 'host')

  const tabDesk = onOpenBrowser === undefined ? undefined : state.desks?.desks.find(desk => desk.place === 'tab')
  const tabLabel = tabDesk === undefined ? ''
    : tabDesk.agentName === undefined ? t('surface.browser') : t('targetPill.agentBrowser', { agent: tabDesk.agentName })

  const handleConnectProfile = async (profileId: string): Promise<void> => {
    if (sshProfiles?.bindSession !== undefined) {
      await sshProfiles.bindSession(sessionId, profileId)
      await model.refreshControlPlane(true)
      model.reload()
      return
    }
    const failure = await model.switchTarget(`ssh:${profileId}`)
    if (failure !== undefined) throw new Error(failure)
  }

  const selectTarget = (targetId: string, alreadyActive = false): void => {
    closeAndFocus()
    if (!alreadyActive) void model.switchTarget(targetId)
  }

  // Which Agents still need a computer arrives with the desk list, so the choice waits for it.
  const addAgentComputer = async (): Promise<void> => {
    if (model.state.getSnapshot().desks === undefined) await model.refreshDesks()
    if ((model.state.getSnapshot().desks?.agentsWithoutComputer.length ?? 0) > 0) openPage('newAgent', true)
    else selectTarget('container:own')
  }

  const showFailure = (error: unknown): void => {
    setAliasError(error instanceof Error ? error.message : String(error))
  }

  // A saved host keeps the menu open until the Session is bound, so a failed connection states its reason there.
  const selectHost = async (targetId: string, alreadyActive: boolean): Promise<void> => {
    if (alreadyActive) {
      closeAndFocus()
      return
    }
    setAliasError(undefined)
    const failure = await model.switchTarget(targetId)
    if (failure !== undefined) setAliasError(failure)
    else if (menuOpenRef.current) closeAndFocus()
  }

  const giveComputer = async (desks: DeskListSnapshot, residentId: string): Promise<void> => {
    if (giving !== undefined) return
    setAliasError(undefined)
    setGiving(residentId)
    const given = await model.runDeskLifecycle({
      action: 'give',
      residentId,
      sizePreset: desks.newComputer.sizePreset,
      source: newComputerSource(desks),
    }).finally(() => { setGiving(undefined) })
    // A refusal, such as a charter change that needs approval, stays in the open menu.
    if (!given) {
      setAliasError(model.state.getSnapshot().deskError)
      return
    }
    if (menuOpenRef.current) closeAndFocus()
    // The computer just added is the one to work in.
    const environmentId = model.state.getSnapshot().desks?.desks.find(desk => desk.residentId === residentId)?.environmentId
    if (environmentId !== undefined) await model.switchTarget(environmentId)
  }

  const aliasText = alias.trim()
  const aliasValid = SSH_ALIAS.test(aliasText)
  // The profile stored for the typed alias, reused when its connection is retried.
  const savedHost = useRef<{ readonly alias: string; readonly id: string }>()
  const addHost = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!aliasValid || adding || sshProfiles === undefined) return
    setAdding(true)
    setAliasError(undefined)
    try {
      if (savedHost.current?.alias !== aliasText) {
        const { id } = await sshProfiles.save({
          name: aliasText, host: aliasText, port: 22, username: '', authMethod: 'ssh-config',
        })
        savedHost.current = { alias: aliasText, id }
      }
      await handleConnectProfile(savedHost.current.id)
      savedHost.current = undefined
      if (menuOpenRef.current) closeAndFocus()
    } catch (error) {
      showFailure(error)
    } finally {
      setAdding(false)
    }
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (page === 'newAgent' || page === 'newSsh' || (page !== null && side === null)) back()
      else closeAndFocus()
      return
    }
    if (event.key === 'Tab') {
      closeAndFocus()
      return
    }
    const inSearch = event.target === searchInputRef.current
    const inField = event.target instanceof HTMLInputElement && !inSearch
    if (inField) return
    if (page !== null && event.key === 'ArrowLeft') {
      event.preventDefault()
      back()
      return
    }
    const inSub = event.target instanceof Node && subRef.current?.contains(event.target) === true
    // Where the group replaces the menu, the menu itself holds only the group's rows.
    const scope = (inSub ? subRef.current : event.currentTarget.querySelector<HTMLElement>('[data-device-main]')) ?? event.currentTarget
    const rows = Array.from(scope.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled'))
    if (inSearch && event.key === 'Enter' && query !== '') {
      event.preventDefault()
      rows[0]?.click()
      return
    }
    if (rows.length === 0 || (inSearch && event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    const currentIndex = rows.findIndex(row => row === event.target)
    let next: number
    switch (event.key) {
      case 'ArrowDown': next = (currentIndex + 1) % rows.length; break
      case 'ArrowUp': next = currentIndex <= 0 ? rows.length - 1 : currentIndex - 1; break
      case 'Home': next = 0; break
      case 'End': next = rows.length - 1; break
      default: return
    }
    event.preventDefault()
    rows[next]?.focus()
  }

  const browserItem = tabDesk === undefined ? null : (
    <button
      key={tabDesk.id} type="button" role="menuitem" className={css.deviceItem}
      disabled={state.controlBusy} data-target-menu-id={tabDesk.id} aria-current={inBrowserTab || undefined}
      onClick={() => {
        closeAndFocus()
        model.selectDesk(tabDesk.id)
        onOpenBrowser?.()
      }}
    >
      <TargetIcon kind="tab" />
      <span className={css.deviceItemText}>{tabLabel}</span>
      {inBrowserTab && <Check size={16} aria-hidden="true" />}
    </button>
  )

  const targetItem = (id: string, kind: ExecutionTargetSummary['kind'], label: string, active: boolean, detail?: string): ReactNode => (
    <button
      key={id} type="button" role="menuitem" className={css.deviceItem}
      disabled={state.controlBusy} data-target-menu-id={id} aria-current={active || undefined}
      onClick={() => {
        if (kind === 'ssh') void selectHost(id, active)
        else selectTarget(id, active)
        // In the Host world the choice of this computer also shows it; the switch alone leaves the browser in view.
        if (kind === 'host') model.showThisComputer()
      }}
    >
      <TargetIcon kind={kind} />
      <span className={css.deviceItemText}>{label}</span>
      {detail !== undefined && <span className={css.deviceItemDetail}>{detail}</span>}
      {active && <Check size={16} aria-hidden="true" />}
    </button>
  )

  const category = (name: DeviceGroup, label: string): ReactNode => {
    const browser = name === 'agent' && inBrowserTab && tabDesk !== undefined
    const active = browser || activeKind === (name === 'agent' ? 'container' : 'ssh')
    return (
      <button
        type="button" role="menuitem" className={css.deviceItem} data-device-group={name}
        aria-label={label} aria-expanded={group === name}
        onPointerEnter={(event) => { if (event.pointerType === 'mouse' && side !== null) openPage(name, false) }}
        onClick={() => { openPage(name, true) }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.click()
          }
        }}
      >
        {name === 'ssh' ? <Globe size={16} aria-hidden="true" /> : <Cloud size={16} aria-hidden="true" />}
        <span>{label}</span>
        <span className={css.deviceItemDetail}>{browser ? t('surface.browser') : active ? boundAgent ?? activeTarget?.label ?? '' : ''}</span>
        {active && <Check size={14} aria-hidden="true" />}
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    )
  }

  const addButton = (label: string, onClick: () => void, data: Readonly<Record<string, string>>): ReactNode => (
    <button type="button" role="menuitem" className={css.deviceItem} disabled={state.controlBusy} onClick={onClick} {...data}>
      <Plus size={16} aria-hidden="true" />{label}
    </button>
  )

  const subLabel = group === 'ssh' ? sshLabel : agentLabel
  const subList = page === null ? null : (
    <div
      ref={subRef} className={css.deviceList} role="menu" aria-label={subLabel} data-side={side ?? undefined}
      style={side === null ? undefined : sideAt}
    >
      {(side === null || page !== group) && (
        <button type="button" className={css.deviceItem} data-menu-back="" onClick={back}>
          <ChevronLeft size={16} aria-hidden="true" />{subLabel}
        </button>
      )}
      {page === 'agent' && (
        <>
          {browserItem}
          {containerTargets.map(target =>
            targetItem(target.id, target.kind, target.label || agentLabel, target.active, formatTargetSub(target)))}
          {activeKind !== 'host' && targetItem('container:auto', 'container', t('targetPill.auto'), false)}
          <div className={css.deviceSeparator} role="separator" />
          {addButton(t('targetPill.newContainer'), () => { void addAgentComputer() }, { 'data-target-menu-id': 'container:own' })}
          <button type="button" role="menuitem" className={css.deviceItem}
            onClick={() => { closeAndFocus(); onOpenWorkstation() }}>
            <SlidersHorizontal size={16} aria-hidden="true" />{t('targetPill.openWorkstation')}
          </button>
        </>
      )}
      {page === 'newAgent' && desks?.agentsWithoutComputer.map(agent => (
        // The rows keep focus while a computer starts, so they are marked instead of disabled.
        <button key={agent.residentId} type="button" role="menuitem" className={css.deviceItem}
          aria-busy={giving === agent.residentId || undefined} aria-disabled={giving !== undefined || undefined}
          onClick={() => { void giveComputer(desks, agent.residentId) }}>
          <Cloud size={16} aria-hidden="true" /><span>{agent.name}</span>
          {giving === agent.residentId && <span className={css.deviceItemDetail} role="status">{t('targetPill.startingComputer')}</span>}
        </button>
      ))}
      {page === 'newAgent' && aliasError !== undefined && <div className={css.deviceAddHost}><small role="alert">{aliasError}</small></div>}
      {page === 'ssh' && (
        <>
          {sshTargets.map(target =>
            targetItem(target.id, target.kind, target.label || sshLabel, target.active, formatTargetSub(target)))}
          {aliasError !== undefined && <div className={css.deviceAddHost}><small role="alert">{aliasError}</small></div>}
          <div className={css.deviceSeparator} role="separator" />
          {addButton(t('targetPill.connectSsh'), () => {
            if (sshProfiles === undefined) {
              closeMenu()
              setSshOpen(true)
            } else openPage('newSsh', true)
          }, { 'data-target-connect-ssh': '' })}
        </>
      )}
      {page === 'newSsh' && (
        <form className={css.deviceAddHost} aria-busy={adding} onSubmit={(event) => { void addHost(event) }}>
          <input
            className={css.deviceAlias} placeholder={t('targetPill.aliasPlaceholder')} aria-label={t('targetPill.alias')} autoComplete="off"
            maxLength={49} value={alias} aria-invalid={aliasText !== '' && !aliasValid ? true : undefined}
            onChange={(event) => { setAlias(event.target.value); setAliasError(undefined) }}
          />
          <small role={aliasError === undefined ? undefined : 'alert'} aria-live="polite">
            {aliasError ?? t(adding ? 'connection.connecting' : aliasText !== '' && !aliasValid ? 'targetPill.aliasInvalid' : 'targetPill.aliasHint')}
          </small>
          <Button type="submit" variant="secondary" size="sm" disabled={!aliasValid || adding}>{t('targetPill.addAndSelect')}</Button>
        </form>
      )}
    </div>
  )

  return (
    <div
      ref={rootRef} className={title === undefined ? css.targetPillWrap : css.titlePickerWrap} data-device-picker="true"
      data-session-seat={title === undefined ? 'target' : undefined}
      // Presses in the title's portaled menu must not start a tab drag; a press on the trigger still may.
      onPointerDown={title === undefined ? undefined : (event) => {
        if (!(event.target instanceof Node) || buttonRef.current?.contains(event.target) !== true) event.stopPropagation()
      }}
    >
      <button
        ref={buttonRef} type="button" className={title === undefined ? css.targetPillButton : css.titlePickerButton}
        aria-label={title !== undefined ? t('targetPill.switchDesktop')
          : t('targetPill.aria', {
            device: inBrowserTab && tabDesk?.agentName !== undefined ? t('targetPill.agentBrowserTab', { agent: tabDesk.agentName })
              : activeKind === 'ssh' && activeTarget?.label ? `SSH · ${activeTarget.label}`
                : boundAgent !== undefined && !inBrowserTab ? t('targetPill.agentComputerOf', { agent: boundAgent }) : activeLabel,
          })}
        aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} aria-haspopup="menu"
        title={title === undefined ? activeLabel : t('targetPill.switchDesktop')}
        data-environment-target-pill={title === undefined ? '' : undefined}
        data-environment-title-picker={title === undefined ? undefined : ''} data-target-kind={activeKind}
        onPointerDown={title === undefined ? undefined : (event) => {
          if (event.button !== 0) return
          const { clientX, clientY } = event
          // The tab chip captures the pointer for its drag, so no click reaches this button: a release in place opens.
          window.addEventListener('pointerup', (released) => {
            if (Math.hypot(released.clientX - clientX, released.clientY - clientY) < TITLE_PRESS_SLOP_PX) toggleMenu()
          }, { once: true })
        }}
        onClick={(event) => {
          // On the title only a keyboard activation reaches here with a zero click count.
          if (title === undefined || event.detail === 0) toggleMenu()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !menuOpen && !event.nativeEvent.isComposing) {
            event.preventDefault()
            toggleMenu()
          }
        }}
      >
        {title === undefined ? (
          <>
            <TargetIcon kind={inBrowserTab ? 'tab' : activeKind} size={15} />
            <span className={css.targetPillLabel}>{activeLabel === localLabel ? t('targetPill.local') : activeLabel}</span>
          </>
        ) : (
          <>
            {title}
            <ChevronDown size={12} aria-hidden="true" />
          </>
        )}
      </button>
      {menuOpen && createPortal(
        <MenuSurface
          ref={menuRef} id={menuId} className={css.targetPillMenu}
          style={position ?? { left: 12, top: 48, visibility: 'hidden' }}
          role="menu" aria-label={t('targetPill.menu')}
          compact data-environment-target-menu="" data-device-picker-menu="true"
          onKeyDown={onMenuKeyDown}
        >
          {(page === null || side !== null) && (
            <div className={css.deviceMain} data-device-main="">
              <label className={css.targetPillSearchWrap}>
                <Search size={16} aria-hidden="true" />
                <input
                  ref={searchInputRef} type="search" className={css.targetPillSearchInput}
                  aria-label={t('targetPill.searchPlaceholder')} placeholder={t('targetPill.searchPlaceholder')}
                  value={searchQuery} onChange={(event) => { setSearchQuery(event.target.value); setPage(null) }}
                />
              </label>
              {showLocal && targetItem(hostTarget?.id ?? 'host', 'host', t('targetPill.local'), activeKind === 'host' && !inBrowserTab)}
              {query === '' ? (
                <>
                  {category('ssh', sshLabel)}
                  {category('agent', agentLabel)}
                </>
              ) : (
                <>
                  {filteredSsh.map(target =>
                    targetItem(target.id, target.kind, target.label || sshLabel, target.active, formatTargetSub(target)))}
                  {tabDesk !== undefined && matchesSearch(query, tabLabel) && browserItem}
                  {filteredContainers.map(target =>
                    targetItem(target.id, target.kind, target.label || agentLabel, target.active, formatTargetSub(target)))}
                  {!showLocal && filteredContainers.length === 0 && filteredSsh.length === 0
                    && !(tabDesk !== undefined && matchesSearch(query, tabLabel)) && (
                    <p className={css.targetPillEmpty}>{t('targetPill.noMatches')}</p>
                  )}
                </>
              )}
            </div>
          )}
          {subList}
        </MenuSurface>,
        document.body,
      )}
      <SshProfileModal
        open={sshOpen}
        onClose={() => { setSshOpen(false); buttonRef.current?.focus() }}
        sshProfiles={sshProfiles}
        onChanged={() => { void model.refreshControlPlane(true) }}
        onConnectProfile={handleConnectProfile}
        t={t}
      />
    </div>
  )
}
