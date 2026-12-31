/** Session execution device picker and SSH profile manager. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Cloud, Globe, Laptop, Plus, Search, SlidersHorizontal,
  SquareTerminal,
} from 'lucide-react'
import {
  ErrorBar, MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer, isComposingKey, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DirectoryPickerTarget, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionFolder } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { DeskListSnapshot, ExecutionTargetKind, ExecutionTargetSummary } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import { canCreateComputer, ComputerSetup, isManagedRuntime, RuntimeOptions } from './DeskOptions.tsx'
import { SshHostStatus, SshProfileModal, sshFailureOf, sshProblemText, type EnvironmentTranslate } from './SshProfileModal.tsx'
import { connectSshProfile, SshConnectError, type SshHostKey, type SshProfilesRemote } from './ssh-profiles.ts'
import css from './environment-view.module.css'
import { withoutFrames } from './steady-state.ts'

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
  /** Kind of device the Session log records. */
  readonly recordedDevice?: HostObservable<ExecutionTargetKind | null> | undefined
  /** Whether the Session has already started; when true, mid-session target switching is locked. */
  readonly sessionStarted?: HostObservable<boolean> | undefined
  /** Updates the shared SSH Profile Manager modal open state when provided. */
  readonly setSshModalOpen?: ((open: boolean) => void) | undefined
  /** Select a device and commit its working folder optimistically through `uiWorkspace.selectLocation`. */
  readonly onSelectLocation?: ((location: WorkspaceLocation) => Promise<void>) | undefined
  /** Refresh cached device targets in the background when the menu opens. */
  readonly onOpenDeviceMenu?: (() => void) | undefined
  /** Reactive observables bound to hooks by the slot engine. */
  readonly hooks: {
    /** Reactive environment view state. */
    readonly view: HostObservable<EnvironmentViewState>
    /** Optional shared SSH modal open flag driven by command palette shortcuts. */
    readonly sshModalOpen?: HostObservable<boolean> | undefined
    /** Live working folder of this Session from `uiWorkspace.locationOf(sessionId)`. */
    readonly sessionFolder?: HostObservable<SessionFolder | undefined> | undefined
    /** Cached device targets from `uiWorkspace.directoryTargets`. */
    readonly directoryTargets?: HostObservable<readonly DirectoryPickerTarget[]> | undefined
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
  /** Kind of device the Session log records; names the device until the Host has listed the devices. */
  readonly recordedDevice?: HostObservable<ExecutionTargetKind | null> | undefined
  /** Whether the Session has already started; locks mid-session target switching when true. */
  readonly sessionStarted?: boolean | HostObservable<boolean> | undefined
  /** Content of the Environment tab title; when present the trigger is the title's desktop switcher. */
  readonly title?: ReactNode | undefined
  /** Reactive selector over {@link EnvironmentViewState}. */
  readonly useView: <Selected>(selector: (state: EnvironmentViewState) => Selected) => Selected
  /** Optional reactive selector over the shared SSH modal open flag. */
  readonly useSshModalOpen?: (<Selected>(selector: (open: boolean) => Selected) => Selected) | undefined
  /** Optional reactive selector over the Session's working folder. */
  readonly useSessionFolder?: (<Selected>(selector: (folder: SessionFolder | undefined) => Selected) => Selected) | undefined
  /** Optional reactive selector over cached directory-picker targets. */
  readonly useDirectoryTargets?: (<Selected>(selector: (targets: readonly DirectoryPickerTarget[]) => Selected) => Selected) | undefined
  /** Optional setter for the shared SSH modal open flag. */
  readonly setSshModalOpen?: ((open: boolean) => void) | undefined
  /** Select a device and commit its working folder optimistically through `uiWorkspace.selectLocation`. */
  readonly onSelectLocation?: ((location: WorkspaceLocation) => Promise<void>) | undefined
  /** Refresh cached device targets in the background when the menu opens. */
  readonly onOpenDeviceMenu?: (() => void) | undefined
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
type DevicePage = DeviceGroup | 'newAgent'

/** Width of the side list plus its gap, needed beside the menu to open it there. */
const SIDE_LIST_ROOM_PX = 242
const SIDE_LIST_GAP_PX = 5
/** Pointer travel below which a press on the tab title opens the menu; further travel drags the tab. */
const TITLE_PRESS_SLOP_PX = 4

function mergeTargetsFromCache(
  controlTargets: readonly ExecutionTargetSummary[],
  cached: readonly DirectoryPickerTarget[],
): ExecutionTargetSummary[] {
  if (cached.length === 0) return [...controlTargets]
  const merged = [...controlTargets]
  for (const entry of cached) {
    if (entry.location.kind === 'host') {
      if (!merged.some(item => item.kind === 'host')) {
        merged.unshift({
          id: 'host', kind: 'host', label: entry.label, provider: 'host',
          active: false, state: 'running', health: 'healthy',
        })
      }
      continue
    }
    if (entry.location.kind === 'ssh') {
      const profileId = entry.location.profileId
      const alias = entry.location.hostLabel ?? (entry.label || profileId)
      const id = `ssh:${alias}`
      const exists = merged.some(item => item.kind === 'ssh'
        && (item.id === id || item.id === `ssh:${profileId}` || (item.label !== '' && item.label === alias)))
      if (!exists) {
        merged.push({
          id,
          kind: 'ssh',
          label: alias,
          provider: 'ssh',
          active: false,
          state: 'running',
          health: entry.online === false ? 'offline' : 'healthy',
          ...(entry.overlay === undefined ? {} : { overlayProvider: entry.overlay.provider }),
        })
      }
      continue
    }
    const envId = entry.location.environmentId
    if (!merged.some(item => item.kind === 'container' && item.id === envId)) {
      merged.push({
        id: envId,
        kind: 'container',
        label: entry.label || entry.location.label || '',
        provider: 'docker',
        active: false,
        state: 'running',
        health: entry.online === false ? 'offline' : 'healthy',
      })
    }
  }
  return merged
}

function targetMatchesFolder(target: ExecutionTargetSummary, location: WorkspaceLocation, inBrowserTab: boolean): boolean {
  if (location.kind === 'host') return target.kind === 'host' && !inBrowserTab
  if (location.kind === 'ssh') {
    if (target.kind !== 'ssh') return false
    const alias = location.hostLabel ?? location.profileId
    return target.id === `ssh:${alias}`
      || target.id === `ssh:${location.profileId}`
      || (target.label !== '' && (target.label === alias || target.label === location.profileId))
  }
  return target.kind === 'container' && target.id === location.environmentId
}

function locationForTarget(
  id: string,
  kind: ExecutionTargetSummary['kind'],
  label: string,
  cached: readonly DirectoryPickerTarget[],
): WorkspaceLocation {
  if (kind === 'host') return { kind: 'host' }
  if (kind === 'container') {
    return label !== ''
      ? { kind: 'environment', environmentId: id, label }
      : { kind: 'environment', environmentId: id }
  }
  const rawAlias = id.startsWith('ssh:') ? id.slice(4) : id
  const matched = cached.find(item => item.location.kind === 'ssh'
    && (item.location.profileId === rawAlias || item.location.hostLabel === rawAlias
      || (label !== '' && (item.label === label || item.location.hostLabel === label))))
  if (matched?.location.kind === 'ssh') {
    const hostLabel = matched.location.hostLabel ?? (label || rawAlias)
    return { kind: 'ssh', profileId: matched.location.profileId, hostLabel }
  }
  return { kind: 'ssh', profileId: rawAlias, hostLabel: label || rawAlias }
}

/**
 * Render the composer's device selector and SSH profile manager.
 * @param props - Session target state, SSH profile actions, workstation opener, and localized labels.
 * @returns Picker trigger, portaled device menu, and SSH profile modal.
 */
export function EnvironmentTargetPill({
  sessionId, model, sshProfiles, onOpenWorkstation, onOpenBrowser, title,
  useView, useSshModalOpen, useSessionFolder, useDirectoryTargets,
  setSshModalOpen, onSelectLocation, onOpenDeviceMenu,
  operatesBrowserTab, recordedDevice, sessionStarted, t,
}: EnvironmentTargetPillProps): ReactNode {
  const [steady] = useState(withoutFrames)
  const state = useView(steady)
  const folder = title === undefined ? useSessionFolder?.(value => value) : undefined
  const cachedDirectoryTargets = useDirectoryTargets?.(value => value) ?? []
  const usesLocationTruth = title === undefined && onSelectLocation !== undefined
  const sessionStartedObs = typeof sessionStarted === 'object' ? sessionStarted : undefined
  const observedSessionStarted = useSyncExternalStore(
    useCallback((changed: () => void) => sessionStartedObs?.subscribe(changed) ?? noSubscription, [sessionStartedObs]),
    () => sessionStartedObs?.getSnapshot() === true,
  )
  const started = folder !== undefined
    ? folder.started
    : (typeof sessionStarted === 'boolean' ? sessionStarted : observedSessionStarted)
  // When wired to `uiWorkspace.selectLocation`, a started conversation still opens the menu to start a new conversation elsewhere.
  const locked = !usesLocationTruth && started
  const sharedModalOpen = useSshModalOpen?.(value => value)
  const [localModalOpen, setLocalModalOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [page, setPage] = useState<DevicePage | null>(null)
  const [side, setSide] = useState<'left' | 'right' | null>(null)
  const [sideAt, setSideAt] = useState({ top: 0, left: 0 })
  const [aliasError, setAliasError] = useState<string | undefined>(undefined)
  const [pillError, setPillError] = useState<string | undefined>(undefined)
  const [dismissedNotice, setDismissedNotice] = useState<string | undefined>(undefined)
  // The server the last connection had no key for; connecting to it needs the person's confirmation.
  const [untrusted, setUntrusted] = useState<{ readonly alias: string; readonly hostKey: SshHostKey }>()
  const [addingHost, setAddingHost] = useState(false)
  const [adding, setAdding] = useState(false)
  // The Agent whose computer is being created; a container needs several seconds to start.
  const [giving, setGiving] = useState<string | undefined>(undefined)
  const group: DeviceGroup | null = page === 'newAgent' ? 'agent' : page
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

  const connection = useRef(0)
  useEffect(() => () => { connection.current++ }, [sessionId])
  // Which hosts answer is measured in the background while the list of hosts is on screen.
  useEffect(() => {
    if (page !== 'ssh' || sshProfiles?.checkHosts === undefined) return
    void sshProfiles.checkHosts().then(() => model.refreshControlPlane(true))
      .catch((_checkFailed: unknown) => { /* The list keeps the last results; connecting reports its own failure. */ })
  }, [page, sshProfiles, model])
  const closeMenu = (): void => {
    setMenuOpen(false)
    setPage(null)
    setSearchQuery('')
    setAliasError(undefined)
    setUntrusted(undefined)
    returnGroup.current = null
  }
  const closeAndFocus = (): void => {
    closeMenu()
    buttonRef.current?.focus()
  }

  const menuOpenRef = useRef(menuOpen)
  menuOpenRef.current = menuOpen
  useEffect(() => {
    if (locked && menuOpen) closeMenu()
  }, [locked, menuOpen])
  const toggleMenu = (): void => {
    if (locked) return
    if (menuOpenRef.current) closeMenu()
    else {
      setMenuOpen(true)
      setAliasError(undefined)
      setPillError(undefined)
      onOpenDeviceMenu?.()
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
    if (next !== page) setAliasError(undefined)
    takeFocus.current = focus
    if (next === 'agent' || next === 'ssh') returnGroup.current = next
    setPage(next)
  }
  const back = (): void => {
    if (page === 'newAgent') {
      openPage('agent', true)
      return
    }
    returnGroup.current = group
    setPage(null)
    if (side !== null) menuRef.current?.querySelector<HTMLButtonElement>(`[data-device-group="${group}"]`)?.focus()
  }

  const environment = state.status?.environment
  const recorded = useSyncExternalStore(
    useCallback((changed: () => void) => recordedDevice?.subscribe(changed) ?? noSubscription, [recordedDevice]),
    () => recordedDevice?.getSnapshot() ?? null)
  // The recorded place keeps the answer while no live tab is attached.
  const operatedTab = useSyncExternalStore(
    useCallback((changed: () => void) => operatesBrowserTab?.subscribe(changed) ?? noSubscription, [operatesBrowserTab]),
    () => operatesBrowserTab?.getSnapshot() === true)
  const rawTargets = mergeTargetsFromCache(state.controlPlane?.targets ?? [], cachedDirectoryTargets)
  const preliminaryKind: ExecutionTargetSummary['kind'] = folder !== undefined
    ? (folder.location.kind === 'host' ? 'host' : folder.location.kind === 'ssh' ? 'ssh' : 'container')
    : (rawTargets.find(target => target.active)?.kind
      ?? (environment == null ? recorded ?? 'host'
        : environment.provider === 'ssh' ? 'ssh' : environment.provider === 'host' ? 'host' : 'container'))
  const inBrowserTab = preliminaryKind === 'host' && (state.browserMeta?.agentTab !== undefined || operatedTab)
    && !(state.previewOnly === true && state.activeDeskId === 'mine')
  const targets = folder === undefined
    ? rawTargets
    : rawTargets.map((item) => {
      const active = targetMatchesFolder(item, folder.location, inBrowserTab)
      return item.active === active ? item : { ...item, active }
    })
  const activeTarget = targets.find(target => target.active)
  const activeKind = preliminaryKind
  const containerTargets = targets.filter(target => target.kind === 'container' && target.id !== 'container:own')
  const listsComputers = menuOpen && containerTargets.length > 0
  // Only the desk list names the Agent a computer belongs to.
  useEffect(() => {
    if (activeKind === 'container' || inBrowserTab || listsComputers) void model.refreshDesks()
  }, [model, activeKind, activeTarget?.id, inBrowserTab, listsComputers])
  const desks = state.desks
  const agentLabel = t('targetPill.container')
  const sshLabel = t('targetPill.section.ssh')
  const localLabel = t('targetPill.host')
  const boundAgent = activeKind !== 'container' ? undefined
    : state.desks?.desks.find(desk => desk.place === 'own'
      && (folder?.location.kind === 'environment'
        ? desk.environmentId === folder.location.environmentId
        : desk.activeSessionId === sessionId))?.agentName
  const folderSshAlias = folder?.location.kind === 'ssh'
    ? (folder.location.hostLabel ?? activeTarget?.label ?? folder.location.profileId)
    : undefined
  const folderEnvLabel = folder?.location.kind === 'environment' && folder.location.label !== undefined && folder.location.label !== ''
    ? folder.location.label
    : undefined
  const activeLabel = inBrowserTab ? t('surface.browser')
    : boundAgent !== undefined ? boundAgent
      : folderSshAlias !== undefined ? t('targetPill.ssh', { alias: folderSshAlias || t('targets.ssh') })
        : folderEnvLabel !== undefined ? folderEnvLabel
          : activeTarget === undefined
            ? activeKind === 'container' ? agentLabel : activeKind === 'ssh' ? sshLabel : localLabel
            : targetDisplayLabel(activeTarget, t)
  const hostTarget = targets.find(target => target.kind === 'host')
  const sshTargets = targets.filter(target => target.kind === 'ssh')
  const ownerOf = (target: ExecutionTargetSummary): string | undefined => target.active && boundAgent !== undefined ? boundAgent
    : desks?.desks.find(desk => desk.place === 'own' && desk.environmentId === target.id)?.agentName
  const nameless = containerTargets.filter(target => target.label === '' && ownerOf(target) === undefined)
  /** A computer without its own label carries its Agent's name; several without either are numbered. */
  const computerName = (target: ExecutionTargetSummary): string => {
    const owner = ownerOf(target)
    if (target.label !== '') return target.label
    if (owner !== undefined) return t('targetPill.agentComputerOf', { agent: owner })
    return nameless.length > 1 ? `${agentLabel} ${String(nameless.indexOf(target) + 1)}` : agentLabel
  }
  const query = searchQuery.trim()
  const filteredContainers = containerTargets.filter(target => matchesSearch(query, computerName(target), agentLabel))
  const filteredSsh = sshTargets.filter(target => matchesSearch(query, target.label, target.os, sshLabel))
  const showLocal = matchesSearch(query, t('targetPill.local'), localLabel, 'local', 'host')

  const tabDesk = onOpenBrowser === undefined ? undefined : state.desks?.desks.find(desk => desk.place === 'tab')
  const tabLabel = tabDesk === undefined ? ''
    : tabDesk.agentName === undefined ? t('surface.browser') : t('targetPill.agentBrowser', { agent: tabDesk.agentName })

  // Set by the person's Cancel, so that the refusal it causes is not reported as a failure.
  const cancelled = useRef(false)
  const cancelSetup = (alias: string): void => {
    cancelled.current = true
    void sshProfiles?.cancelConnect?.(alias).catch(showFailure)
  }

  const handleConnectProfile = async (profileId: string): Promise<void> => {
    if (usesLocationTruth) {
      const profiles = await sshProfiles?.list().catch(() => []) ?? []
      const profile = profiles.find(item => item.id === profileId)
      const hostLabel = profile?.name || profile?.host
      onOpenDeviceMenu?.()
      await onSelectLocation(hostLabel !== undefined && hostLabel !== ''
        ? { kind: 'ssh', profileId, hostLabel }
        : { kind: 'ssh', profileId })
      return
    }
    await connectSshProfile(model, sshProfiles, sessionId, profileId, t)
  }

  const selectTarget = (targetId: string, alreadyActive = false): void => {
    closeAndFocus()
    if (alreadyActive) return
    setPillError(undefined)
    setDismissedNotice(undefined)
    void model.switchTarget(targetId).then((failure) => {
      if (failure !== undefined) {
        setPillError(typeof failure === 'string' ? failure : sshProblemText(t, failure))
      }
    })
  }

  // Which Agents still need a computer arrives with the desk list, so the choice waits for it.
  const addAgentComputer = async (): Promise<void> => {
    if (model.state.getSnapshot().desks === undefined) await model.refreshDesks()
    const desks = model.state.getSnapshot().desks
    if (!menuOpenRef.current) return
    if (desks === undefined) {
      if (targets.some(target => target.id === 'container:own')) await selectHost('container:own', false)
      else setAliasError(t('settings.loadFailed'))
      return
    }
    if (!desks.containerRuntime.canProvisionLocalContainer || desks.agentsWithoutComputer.length > 0) openPage('newAgent', true)
    else await selectHost('container:own', false)
  }

  const showFailure = (error: unknown): void => {
    if (cancelled.current) return
    const text = error instanceof SshConnectError ? sshProblemText(t, error)
      : error instanceof Error ? error.message : String(error)
    setAliasError(text)
    if (!menuOpenRef.current) setPillError(text)
  }

  // A saved host keeps the menu open until the Session is bound, so a failed connection states its reason there.
  const selectHost = async (targetId: string, alreadyActive: boolean): Promise<void> => {
    if (alreadyActive) {
      closeAndFocus()
      return
    }
    setAliasError(undefined)
    setPillError(undefined)
    setDismissedNotice(undefined)
    cancelled.current = false
    const failure = await model.switchTarget(targetId)
    if (failure !== undefined) {
      const text = typeof failure === 'string' ? failure : sshProblemText(t, failure)
      setAliasError(text)
      if (!menuOpenRef.current) setPillError(text)
    } else if (menuOpenRef.current) {
      closeAndFocus()
    }
  }

  const giveComputer = async (desks: DeskListSnapshot, residentId: string): Promise<void> => {
    if (giving !== undefined || state.deskBusy) return
    setAliasError(undefined)
    setGiving(residentId)
    const given = await model.runDeskLifecycle({
      action: 'give',
      residentId,
      sizePreset: desks.newComputer.sizePreset,
      source: 'local-docker',
    }).finally(() => { setGiving(undefined) })
    // A refusal, such as a charter change that needs approval, stays in the open menu.
    if (!given) {
      setAliasError(model.state.getSnapshot().deskError)
      return
    }
    const givenDesk = model.state.getSnapshot().desks?.desks.find(desk => desk.residentId === residentId)
    const environmentId = givenDesk?.environmentId
    if (environmentId === undefined) {
      setAliasError(t('lifecycle.computerMissing'))
      return
    }
    if (usesLocationTruth) {
      closeAndFocus()
      const label = givenDesk?.agentName ? t('targetPill.agentComputerOf', { agent: givenDesk.agentName }) : givenDesk?.label
      await onSelectLocation(label !== undefined && label !== ''
        ? { kind: 'environment', environmentId, label }
        : { kind: 'environment', environmentId }).catch(() => undefined)
      return
    }
    await selectHost(environmentId, false)
  }

  // The profile stored for a config host, reused when its connection is retried.
  const savedHost = useRef<{ readonly alias: string; readonly id: string }>()

  const connectAlias = async (name: string, trustFingerprint?: string): Promise<void> => {
    if (adding || sshProfiles === undefined) return
    const current = ++connection.current
    cancelled.current = false
    const stillMounted = (): boolean => current === connection.current
    setAdding(true)
    setAliasError(undefined)
    setPillError(undefined)
    setUntrusted(undefined)
    try {
      if (savedHost.current?.alias !== name) {
        const profile = await sshProfiles.importAlias?.(name)
        // A host of the deployment configuration has no profile to save or test.
        if (profile === undefined) {
          await selectHost(`ssh:${name}`, false)
          return
        }
        savedHost.current = { alias: name, id: profile.id }
      }
      if (!stillMounted()) return
      const id = savedHost.current.id
      const verified = await (trustFingerprint === undefined
        ? sshProfiles.test(id) : sshProfiles.test(id, undefined, trustFingerprint))
      if (!verified.ok) {
        if (verified.hostKey !== undefined && stillMounted()) setUntrusted({ alias: name, hostKey: verified.hostKey })
        throw new Error(sshFailureOf(t, verified, undefined).text)
      }
      if (!stillMounted()) return
      await handleConnectProfile(id)
      savedHost.current = undefined
      if (stillMounted() && menuOpenRef.current) closeAndFocus()
    } catch (error) {
      if (stillMounted()) showFailure(error)
    } finally {
      setAdding(false)
    }
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (page === 'newAgent' || (page !== null && side === null)) back()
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
      disabled={!usesLocationTruth && state.controlBusy} data-target-menu-id={tabDesk.id} aria-current={inBrowserTab || undefined}
      onClick={() => {
        closeAndFocus()
        if (usesLocationTruth) {
          if (!started || activeKind !== 'host') {
            void onSelectLocation({ kind: 'host' }).catch(() => undefined)
          }
          model.selectDesk(tabDesk.id)
          onOpenBrowser?.()
          return
        }
        void (async () => {
          if (activeKind !== 'host') {
            const failure = await model.switchTarget('host')
            if (failure !== undefined) return
          }
          model.selectDesk(tabDesk.id)
          onOpenBrowser?.()
        })()
      }}
    >
      <TargetIcon kind="tab" />
      <span className={css.deviceItemText}>{tabLabel}</span>
      {inBrowserTab && <Check size={16} aria-hidden="true" />}
    </button>
  )

  const targetItem = (
    id: string,
    kind: ExecutionTargetSummary['kind'],
    label: string,
    active: boolean,
    detail?: string,
    lost = false,
    overlayProvider?: 'tailscale' | 'netbird',
  ): ReactNode => (
    <button
      key={id} type="button" role="menuitem" className={css.deviceItem}
      disabled={(!usesLocationTruth && state.controlBusy) || adding} data-target-menu-id={id} aria-current={active || undefined}
      onClick={() => {
        if (usesLocationTruth) {
          closeAndFocus()
          if (started && active) {
            if (canOpenLockedView) {
              if (inBrowserTab) (onOpenBrowser ?? onOpenWorkstation)()
              else onOpenWorkstation()
            }
            return
          }
          setPillError(undefined)
          setDismissedNotice(undefined)
          if (kind === 'host') model.showThisComputer()
          void onSelectLocation(locationForTarget(id, kind, label, cachedDirectoryTargets)).catch(() => undefined)
          return
        }
        // Choosing the host in use again reconnects it when its connection is gone.
        const inUse = active && !lost
        if (kind === 'ssh' && !inUse && id.startsWith('ssh:') && sshProfiles?.importAlias) void connectAlias(id.slice(4))
        else if (kind === 'ssh') void selectHost(id, inUse)
        else selectTarget(id, active)
        // In the Host world the choice of this computer also shows it; the switch alone leaves the browser in view.
        if (kind === 'host') model.showThisComputer()
      }}
    >
      <TargetIcon kind={kind} />
      <span className={css.deviceItemText}>{label}</span>
      {overlayProvider !== undefined && (
        <span className={css.overlayBadge} data-overlay-provider={overlayProvider}>
          {t(overlayProvider === 'tailscale' ? 'ssh.overlay.tailscale' : 'ssh.overlay.netbird')}
        </span>
      )}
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
            targetItem(target.id, target.kind, computerName(target), target.active, formatTargetSub(target)))}
          {!usesLocationTruth && activeKind !== 'host' && targetItem('container:auto', 'container', t('targetPill.auto'), false)}
          <div className={css.deviceSeparator} role="separator" />
          {addButton(t('targetPill.newContainer'), () => { void addAgentComputer() }, { 'data-target-menu-id': 'container:own' })}
          <button type="button" role="menuitem" className={css.deviceItem}
            onClick={() => { closeAndFocus(); onOpenWorkstation() }}>
            <SlidersHorizontal size={16} aria-hidden="true" />{t('targetPill.openWorkstation')}
          </button>
        </>
      )}
      {page === 'newAgent' && desks !== undefined && <div className={css.deviceAddHost}>
        <ComputerSetup runtime={desks.containerRuntime} busy={state.deskBusy} t={t}
          onLifecycle={(request) => { void model.runDeskLifecycle(request) }} />
      </div>}
      {page === 'newAgent' && desks !== undefined && !canCreateComputer(desks.containerRuntime) && (
        <div className={css.deviceAddHost}>
          {/* With an engine of its own, Orsus shows one button and nothing to install by hand. */}
          {!desks.containerRuntime.installOptions.some(option => isManagedRuntime(option.id))
            && <small role="status">{t('lifecycle.runtimeMissingBody')}</small>}
          <RuntimeOptions runtime={desks.containerRuntime} busy={state.deskBusy} t={t} onStart={(request) => {
            setAliasError(undefined)
            void model.runDeskLifecycle(request).then((ok) => {
              if (!ok) setAliasError(model.state.getSnapshot().deskError)
            })
          }} />
          {!desks.containerRuntime.installOptions.some(option => isManagedRuntime(option.id))
            && <Button type="button" variant="secondary" size="sm" disabled={state.deskBusy}
              onClick={() => { void model.reprobeContainerRuntime().catch(showFailure) }}>{t('lifecycle.runtimeReprobe')}</Button>}
        </div>
      )}
      {page === 'newAgent' && desks !== undefined && canCreateComputer(desks.containerRuntime) && desks.agentsWithoutComputer.map(agent => (
        // The rows keep focus while a computer starts, so they are marked instead of disabled.
        <button key={agent.residentId} type="button" role="menuitem" className={css.deviceItem}
          aria-busy={giving === agent.residentId || undefined} aria-disabled={giving !== undefined || undefined}
          onClick={() => { void giveComputer(desks, agent.residentId) }}>
          <Cloud size={16} aria-hidden="true" /><span>{agent.name}</span>
          {giving === agent.residentId && <span className={css.deviceItemDetail} role="status">{t('targetPill.startingComputer')}</span>}
        </button>
      ))}
      {page === 'newAgent' && desks !== undefined && canCreateComputer(desks.containerRuntime) && desks.agentsWithoutComputer.length === 0
        && addButton(t('targetPill.newContainer'), () => { void selectHost('container:own', false) }, {})}
      {(page === 'newAgent' || page === 'agent') && aliasError !== undefined && <div className={css.deviceAddHost}><small role="alert">{aliasError}</small></div>}
      {page === 'ssh' && (
        <>
          {sshTargets.map(target =>
            targetItem(
              target.id, target.kind, target.label || sshLabel, target.active,
              formatTargetSub(target), target.health === 'offline', target.overlayProvider,
            ))}
          {adding && !sshTargets.some(target => target.setup !== undefined)
            && <div className={css.deviceAddHost}><small role="status">{t('connection.connecting')}</small></div>}
          {sshTargets.map(target => (
            <SshHostStatus key={target.id} target={target} t={t} className={css.deviceAddHost}
              onCancel={sshProfiles?.cancelConnect === undefined ? undefined : () => { cancelSetup(target.id.slice(4)) }} />
          ))}
          {aliasError !== undefined && <div className={css.deviceAddHost}>
            <small role="alert">{aliasError}</small>
            {untrusted !== undefined && <>
              <small>{t('ssh.hostKey.body', { host: untrusted.hostKey.host })}</small>
              <code>{`${untrusted.hostKey.keyType} ${untrusted.hostKey.fingerprint}`}</code>
              <Button type="button" variant="secondary" size="sm" disabled={adding}
                onClick={() => { void connectAlias(untrusted.alias, untrusted.hostKey.fingerprint) }}>{t('ssh.trust')}</Button>
            </>}
          </div>}
          <div className={css.deviceSeparator} role="separator" />
          {sshTargets.length > 0 && <button type="button" role="menuitem" className={css.deviceItem}
            data-target-manage-ssh="" onClick={() => {
              closeMenu()
              setAddingHost(false)
              setSshOpen(true)
            }}><SlidersHorizontal size={16} aria-hidden="true" />{t('ssh.manage')}</button>}
          {addButton(t('targetPill.connectSsh'), () => {
            closeMenu()
            setAddingHost(true)
            setSshOpen(true)
          }, { 'data-target-connect-ssh': '' })}
        </>
      )}
    </div>
  )

  const canOpenLockedView = inBrowserTab
    || activeKind === 'container'
    || activeKind === 'ssh'
    || (environment !== null && environment !== undefined && environment.surfaces.length > 0)
  const pillDeviceName = inBrowserTab && tabDesk?.agentName !== undefined ? t('targetPill.agentBrowserTab', { agent: tabDesk.agentName })
    : activeKind === 'ssh' && (folderSshAlias ?? activeTarget?.label) ? `SSH · ${folderSshAlias ?? activeTarget?.label ?? ''}`
      : boundAgent !== undefined && !inBrowserTab ? t('targetPill.agentComputerOf', { agent: boundAgent }) : activeLabel
  const lockedTitle = t(canOpenLockedView ? 'targetPill.lockedOpen' : 'targetPill.locked', { device: pillDeviceName })
  const handleLockedActivate = (): void => {
    if (!canOpenLockedView) return
    if (inBrowserTab) (onOpenBrowser ?? onOpenWorkstation)()
    else onOpenWorkstation()
  }

  // A started conversation reports the failure in its transcript. The first line is the message, the rest is detail.
  const folderFailure = folder?.phase === 'failed' && !started ? folder.failure?.split('\n', 1)[0] : undefined
  const modelSwitchError = folderFailure ?? (state.notice === 'switch-failed'
    ? (state.switchFailure !== undefined
      ? sshProblemText(t, state.switchFailure)
      : state.switchErrorCode === 'ENVIRONMENT_PROVIDER_UNAVAILABLE' ? t('targets.switchError.ENVIRONMENT_PROVIDER_UNAVAILABLE')
        : state.switchErrorCode === 'IMAGE_NOT_PINNED' ? t('targets.switchError.IMAGE_NOT_PINNED')
          : state.switchErrorCode === 'ENVIRONMENT_CAPACITY' ? t('targets.switchError.ENVIRONMENT_CAPACITY')
            : state.switchErrorCode === 'ENVIRONMENT_EXEC_FAILED' ? t('targets.switchError.ENVIRONMENT_EXEC_FAILED')
              : state.switchErrorCode === 'ENVIRONMENT_INVALID_STATE' ? t('targets.switchError.ENVIRONMENT_INVALID_STATE')
                : state.switchErrorMessage || t('targets.switchFailed'))
    : undefined)
  const modelErrorKey = modelSwitchError === undefined ? undefined : `${state.switchErrorCode ?? ''}:${modelSwitchError}`
  const visibleClosedError = !menuOpen
    ? (pillError ?? (modelErrorKey !== undefined && modelErrorKey !== dismissedNotice ? modelSwitchError : undefined))
    : undefined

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
        aria-label={started ? lockedTitle : title !== undefined ? t('targetPill.switchDesktop')
          : t('targetPill.aria', { device: pillDeviceName })}
        aria-expanded={locked ? undefined : menuOpen}
        aria-controls={!locked && menuOpen ? menuId : undefined}
        aria-haspopup={locked ? undefined : 'menu'}
        aria-disabled={locked && !canOpenLockedView ? true : undefined}
        title={started ? lockedTitle
          : activeTarget?.limit !== undefined ? t('ssh.filesOnly', { host: activeLabel, reason: t(`ssh.limit.${activeTarget.limit.reason}`) })
            : title === undefined ? activeLabel : t('targetPill.switchDesktop')}
        data-environment-target-pill={title === undefined ? '' : undefined}
        data-environment-title-picker={title === undefined ? undefined : ''}
        data-target-kind={activeKind}
        data-target-locked={locked ? 'true' : undefined}
        data-target-started={started ? 'true' : undefined}
        onPointerDown={title === undefined || locked ? undefined : (event) => {
          if (event.button !== 0) return
          const { clientX, clientY } = event
          // The tab chip captures the pointer for its drag, so no click reaches this button: a release in place opens.
          window.addEventListener('pointerup', (released) => {
            if (Math.hypot(released.clientX - clientX, released.clientY - clientY) < TITLE_PRESS_SLOP_PX) toggleMenu()
          }, { once: true })
        }}
        onClick={(event) => {
          if (locked) {
            handleLockedActivate()
            return
          }
          // On the title only a keyboard activation reaches here with a zero click count.
          if (title === undefined || event.detail === 0) toggleMenu()
        }}
        onKeyDown={(event) => {
          if (locked) return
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
            {folder?.phase === 'pending' && (
              <span className={css.targetPillStatus} data-target-connecting="" role="status">
                {t('targetPill.connectingShort')}
              </span>
            )}
            {activeTarget?.limit !== undefined && <span className={css.targetPillLabel} data-ssh-files-only="">{t('ssh.filesOnlyShort')}</span>}
          </>
        ) : (
          <>
            {title}
            {!locked && <ChevronDown size={12} aria-hidden="true" />}
          </>
        )}
      </button>
      {visibleClosedError !== undefined && createPortal(
        <div
          data-target-switch-error=""
          style={{ position: 'fixed', insetBlockEnd: 16, insetInlineEnd: 16, zIndex: 70, maxWidth: 'min(360px, calc(100vw - 24px))' }}
        >
          <ErrorBar onDismiss={() => {
            setPillError(undefined)
            if (modelErrorKey !== undefined) setDismissedNotice(modelErrorKey)
          }}>
            {visibleClosedError}
          </ErrorBar>
        </div>,
        document.body,
      )}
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
              {usesLocationTruth && started && (
                <p className={css.targetPillStartedNote} role="note" data-target-started-note="">
                  {t('targetPill.startedNote', { device: pillDeviceName })}
                </p>
              )}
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
                    targetItem(
                      target.id, target.kind, target.label || sshLabel, target.active,
                      formatTargetSub(target), target.health === 'offline', target.overlayProvider,
                    ))}
                  {tabDesk !== undefined && matchesSearch(query, tabLabel) && browserItem}
                  {filteredContainers.map(target =>
                    targetItem(target.id, target.kind, computerName(target), target.active, formatTargetSub(target)))}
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
        startAdding={addingHost}
        open={sshOpen}
        onClose={() => { setSshOpen(false); setAddingHost(false); buttonRef.current?.focus() }}
        sshProfiles={sshProfiles}
        onChanged={() => { void model.refreshControlPlane(true) }}
        onConnectProfile={handleConnectProfile}
        t={t}
      />
    </div>
  )
}
