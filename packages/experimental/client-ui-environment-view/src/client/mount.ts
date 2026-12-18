/** Remote contribution, tab type, locale, and body registration of the Environment tab. @module */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import type { ScreenPermissionItem, ViewSurface } from '../types.ts'
import { ComputerUseSettingsSection, type ComputerUseSettingsInjected } from './ComputerUseSettings.tsx'
import { ComputerDockHeaderChip, type ComputerDockHeaderChipInjected } from './DockChip.tsx'
import { EnvironmentTab, EnvironmentTitle, type EnvironmentTabInjected } from './EnvironmentTab.tsx'
import { EnvironmentTargetPill, type EnvironmentTargetPillInjected } from './EnvironmentTargetPill.tsx'
import { EnvironmentViewModel, type EnvironmentViewRemote } from './model.ts'
import { resolveSshProfilesRemote } from './ssh-profiles.ts'
import { en, NS, zh } from './locales.ts'

interface ShortcutCommandRegistrationLike {
  readonly id: string
  readonly label: () => string
  readonly aliases: readonly string[]
  readonly defaults: Readonly<Record<string, { readonly code: string; readonly modifiers: readonly ('primary' | 'control' | 'alt' | 'shift' | 'meta')[] }>>
  readonly regions: readonly ('page' | 'editable' | 'terminal')[]
  readonly modals: readonly string[]
  readonly resolve: () => { readonly status: 'handled'; readonly run: () => void } | { readonly status: 'pass' }
}

interface ShortcutsServiceLike {
  register(command: ShortcutCommandRegistrationLike): () => void
}

const COMPUTER_DOCK_SHORTCUT_DEFAULTS = {
  toggle: {
    'desktop:macos': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
    'desktop:windows': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
    'desktop:linux': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
    'web:macos': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
    'web:windows': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
    'web:linux': { code: 'Backslash', modifiers: ['primary', 'shift'] as const },
  },
  previousDesk: {
    'desktop:macos': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'desktop:windows': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'desktop:linux': { code: 'PageUp', modifiers: ['control', 'alt'] as const },
    'web:macos': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'web:windows': { code: 'ArrowLeft', modifiers: ['control', 'alt'] as const },
    'web:linux': { code: 'PageUp', modifiers: ['control', 'alt'] as const },
  },
  nextDesk: {
    'desktop:macos': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'desktop:windows': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'desktop:linux': { code: 'PageDown', modifiers: ['control', 'alt'] as const },
    'web:macos': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'web:windows': { code: 'ArrowRight', modifiers: ['control', 'alt'] as const },
    'web:linux': { code: 'PageDown', modifiers: ['control', 'alt'] as const },
  },
} as const

interface CommandPaletteEntry {
  readonly id: string
  readonly title: string
  readonly section: 'commands'
  readonly keywords: readonly string[]
  readonly onSelect: () => void
}

interface CommandPaletteLike {
  registerProvider(provider: () => readonly CommandPaletteEntry[]): () => void
}

interface DesktopScreenPreloadBridge {
  open?(detail?: { readonly source?: string; readonly sessionId?: string }): void | Promise<void>
  isActive?(): boolean | Promise<boolean>
  subscribe?(listener: (state: { readonly active: boolean; readonly openSessionId?: string }) => void): () => void
  openPermissionSettings?(permission: ScreenPermissionItem['id']): void | Promise<void>
}

interface OptionalLayoutService {
  setRightbarWidth?(px: number | null): void
}

interface OptionalConversationImageService {
  imageUrl?(
    sessionId: SessionId,
    ref: {
      readonly attachmentId: string
      readonly mediaType: 'image/png'
      readonly bytes: number
      readonly width: number
      readonly height: number
    },
  ): Promise<string>
}

const SCREEN_SESSION_STATE_EVENT = 'orsus:screen-session:state' as const
const COMPUTER_DOCK_FOCUS_FRAME_EVENT = 'orsus:computer-dock:focus-frame' as const
const COMPUTER_DOCK_BACK_TO_LIVE_EVENT = 'orsus:computer-dock:back-to-live' as const

function readDesktopScreenCarrier(): {
  readonly desktopPresent: boolean
  readonly bridge?: DesktopScreenPreloadBridge | undefined
} {
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: { readonly screen?: DesktopScreenPreloadBridge }
    }
  ).orsusDesktop
  if (carrier === undefined) return { desktopPresent: false }
  return {
    desktopPresent: true,
    ...(carrier.screen === undefined ? {} : { bridge: carrier.screen }),
  }
}

interface OptionalServices {
  readonly layout: OptionalLayoutService
  readonly uiConversation: OptionalConversationImageService
}

function optionalService<K extends keyof OptionalServices>(scope: Context, name: K): OptionalServices[K] | undefined {
  const candidate: unknown = (scope as { get(service: string): unknown }).get(name)
  return typeof candidate === 'object' && candidate !== null ? candidate : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Step frame focus payload delivered by CUA tool rows into the Computer Dock. */
export interface ComputerDockFocusFramePayload {
  /** Optional owning Session identifier. */
  readonly sessionId?: string | undefined
  /** Originating tool call identifier. */
  readonly callId: string
  /** Surface kind recorded on the step (`'browser'` or `'computer'`). */
  readonly surface: 'browser' | 'computer'
  /** Action method recorded on the step. */
  readonly method: string
  /** Optional durable frame attachment identifier. */
  readonly frameAttachmentId?: string | undefined
  /** Optional target application name. */
  readonly targetApp?: string | undefined
  /** Optional target element label. */
  readonly targetLabel?: string | undefined
  /** Optional capture timestamp in epoch milliseconds. */
  readonly timestamp?: number | undefined
}

/** Return-to-live payload delivered by CUA tool rows into the Computer Dock. */
export interface ComputerDockBackToLivePayload {
  /** Optional owning Session identifier. */
  readonly sessionId?: string | undefined
  /** Optional originating tool call identifier. */
  readonly callId?: string | undefined
}

/** Client service bridging all full-screen entry points (`Use my screen`, composer, palette, approval takeover, settings). */
export interface ScreenSessionEntryService {
  /** Whether full-screen desktop control is available in this runtime. */
  readonly available: boolean
  /** Reactive indicator of whether a full-screen session is currently active. */
  readonly active: ObservableSnapshot<boolean>
  /**
   * Open the full-screen bar or focus an active screen session.
   * @param options - entry source and optional Session id.
   * @returns resolves once the launch request is dispatched.
   */
  open(options?: { readonly source?: string; readonly sessionId?: string }): Promise<void>
  /**
   * Pause the agent for human takeover from either an approval card or chat notice.
   * @param arg - Session id string or structured options object.
   * @returns resolves once the pause or takeover request settles.
   */
  pauseForTakeover(arg?: string | { readonly source?: string; readonly sessionId?: string }): Promise<void>
  /**
   * Hand control back to the agent after a takeover.
   * @param arg - Session id string or structured options object.
   * @returns resolves once the hand-back request settles.
   */
  handBack(arg?: string | { readonly sessionId?: string; readonly takeoverId?: string }): Promise<void>
  /**
   * Pin or clear paused state for a Session.
   * @param arg - Session id string or structured options object containing `pinned`.
   * @param pinnedArg - pinned flag when `arg` is a Session id string.
   * @returns resolves once the pause state update settles.
   */
  setStayPaused(
    arg: string | { readonly sessionId?: string; readonly takeoverId?: string; readonly pinned: boolean },
    pinnedArg?: boolean,
  ): Promise<void>
}

/** Client service allowing CUA conversation step cards to focus recorded frames inside the Computer Dock. */
export interface ComputerDockNavigationService {
  /**
   * Focus one recorded step frame inside the Computer Dock.
   * @param detail - step metadata and optional durable frame attachment id.
   */
  focusFrame(detail: ComputerDockFocusFramePayload): void
  /**
   * Clear step frame inspection and return the Computer Dock to its live surface.
   * @param detail - optional Session and call identifiers.
   */
  backToLive(detail?: ComputerDockBackToLivePayload): void
}

/** Tab kind opened by the Overview popover and by approval cards. */
export const ENVIRONMENT_KIND = 'environment'

/** Implementation identity and keyed slot key of the tab. */
export const ENVIRONMENT_ID = '@moonweaveai/orsus-experimental-client-ui-environment-view'

/** Services required to mount the Remote and the tab. */
export const inject = ['remote', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace']

/** Client service that opens the Environment tab. */
export interface EnvironmentViewOpener {
  /**
   * Open the Environment tab in a Session, creating one when none is in view.
   * @param options - `surface` selects the surface the tab shows first; `sessionId` names the Session to open the tab in,
   *   instead of the one in view.
   * @returns resolves once the tab is requested.
   */
  open(options?: { readonly surface?: ViewSurface; readonly sessionId?: SessionId }): Promise<void>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Opens the Environment tab. */
    environmentViewTab: EnvironmentViewOpener
    /** Connects full-screen control and session-specific takeover actions. */
    screenSessionEntry: ScreenSessionEntryService
    /** Lets CUA conversation step cards inspect recorded frames inside the Computer Dock. */
    computerDock: ComputerDockNavigationService
  }
}

/**
 * Mount the Remote, register the tab, and publish the opener service.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated Remote definitions of the Host controller.
 * @returns disposer withdrawing the tab before the Remote.
 */
export async function mountEnvironmentView(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.environmentView', ...inject.slice(1)], (scope) => {
    const t = scope.locale.bind(NS)
    let surface: ViewSurface = 'browser'
    const remote: EnvironmentViewRemote = scope.remote.environmentView
    const models = new Map<SessionId, EnvironmentViewModel>()
    const sshModalOpen = createSnapshotStore(false)
    const getOrCreateModel = (sessionId: SessionId): EnvironmentViewModel => {
      let model = models.get(sessionId)
      if (model === undefined) {
        model = new EnvironmentViewModel(sessionId, remote, surface, (next) => { surface = next })
        models.set(sessionId, model)
      }
      return model
    }
    scope.effect(() => () => { for (const model of models.values()) model.dispose(); models.clear() }, 'environment-view: models')
    scope.effect(() => scope.locale.register(NS, { en, zh }), 'environment-view: copy')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin', title: () => t('surface.browser'),
    }), 'environment-view: type')
    const opener: EnvironmentViewOpener = {
      open: async (options) => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        const sessionId = options?.sessionId ?? mounted ?? await scope.sidebarRight.resolveOrCreateSession()
        if (options?.surface !== undefined) {
          surface = options.surface
          models.get(sessionId)?.selectOnOpen(options.surface)
        }
        if (options?.sessionId === undefined && mounted !== undefined) {
          scope.sidebarRight.openTab(ENVIRONMENT_KIND)
          return
        }
        scope.sidebarRight.openSessionTab(sessionId, ENVIRONMENT_KIND)
      },
    }

    const desktopCarrier = readDesktopScreenCarrier()
    const screenActiveStore = createSnapshotStore(false)
    scope.effect(() => {
      let live = true
      const cleanups: Array<() => void> = []
      if (desktopCarrier.bridge?.subscribe !== undefined) {
        cleanups.push(desktopCarrier.bridge.subscribe((next) => {
          if (!live) return
          screenActiveStore.set(next.active)
          if (typeof next.openSessionId === 'string' && next.openSessionId.trim()) {
            scope.uiWorkspace.openSession(next.openSessionId as SessionId)
          }
        }))
      }
      if (desktopCarrier.bridge?.isActive !== undefined) {
        void Promise.resolve(desktopCarrier.bridge.isActive()).then((active) => {
          if (live) screenActiveStore.set(active)
        }).catch(() => undefined)
      }
      if (typeof globalThis.addEventListener === 'function') {
        const onState = (event: Event): void => {
          if (!live) return
          const detail: unknown = Reflect.get(event, 'detail')
          if (!isRecord(detail)) return
          if (typeof detail['active'] === 'boolean') screenActiveStore.set(detail['active'])
        }
        globalThis.addEventListener(SCREEN_SESSION_STATE_EVENT, onState)
        cleanups.push(() => { globalThis.removeEventListener(SCREEN_SESSION_STATE_EVENT, onState) })
      }
      return () => {
        live = false
        for (const dispose of cleanups.reverse()) dispose()
      }
    }, 'environment-view: screen active sync')

    const resolveTargetSessionId = async (explicit?: string): Promise<SessionId> => {
      if (explicit !== undefined && explicit !== '') return explicit as SessionId
      return scope.sidebarRight.mounted.getSnapshot() ?? await scope.sidebarRight.resolveOrCreateSession()
    }

    const screenSessionEntry: ScreenSessionEntryService = {
      available: desktopCarrier.desktopPresent || desktopCarrier.bridge !== undefined || remote.openFullScreen !== undefined,
      active: screenActiveStore,
      open: async (options) => {
        if (desktopCarrier.bridge?.open !== undefined) {
          await Promise.resolve(desktopCarrier.bridge.open({
            ...(options?.source === undefined ? {} : { source: options.source }),
            ...(options?.sessionId === undefined ? {} : { sessionId: options.sessionId }),
          }))
          return
        }
        if (remote.openFullScreen !== undefined) {
          const sessionId = await resolveTargetSessionId(options?.sessionId)
          await remote.openFullScreen(sessionId, new AbortController().signal)
        }
      },
      pauseForTakeover: async (arg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg?.sessionId
        const sessionId = await resolveTargetSessionId(explicitSession)
        const existing = models.get(sessionId)
        if (existing !== undefined && existing.state.getSnapshot().connection === 'live') {
          await existing.takeOver()
          return
        }
        if (remote.setPaused !== undefined) {
          await remote.setPaused(sessionId, true, new AbortController().signal).catch(() => undefined)
        }
      },
      handBack: async (arg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg?.sessionId
        const sessionId = await resolveTargetSessionId(explicitSession)
        const existing = models.get(sessionId)
        if (existing !== undefined && existing.state.getSnapshot().takeover !== null) {
          await existing.giveBack()
        }
        if (remote.setPaused !== undefined) {
          await remote.setPaused(sessionId, false, new AbortController().signal).catch(() => undefined)
        }
      },
      setStayPaused: async (arg, pinnedArg) => {
        const explicitSession = typeof arg === 'string' ? arg : arg.sessionId
        const pinned = typeof arg === 'string' ? (pinnedArg ?? true) : arg.pinned
        const sessionId = await resolveTargetSessionId(explicitSession)
        if (remote.setPaused !== undefined) {
          await remote.setPaused(sessionId, pinned, new AbortController().signal).catch(() => undefined)
        }
      },
    }

    const applyDockWidth = (expanded: boolean): void => {
      const layout = optionalService(scope, 'layout')
      if (typeof layout?.setRightbarWidth !== 'function') return
      const width = expanded && typeof window !== 'undefined' ? Math.round(window.innerWidth * 0.7) : null
      layout.setRightbarWidth(width)
    }

    const computerDock: ComputerDockNavigationService = {
      focusFrame: (detail) => {
        void (async () => {
          const sessionId = await resolveTargetSessionId(detail.sessionId)
          const model = getOrCreateModel(sessionId)
          if (model.state.getSnapshot().dockSize === 'chip') {
            model.setDockSize('docked')
            applyDockWidth(false)
          }
          const captionParts = [detail.method, detail.targetApp, detail.targetLabel].filter(
            (part): part is string => part !== undefined && part !== '',
          )
          model.focusStepFrame({
            callId: detail.callId,
            surface: detail.surface,
            method: detail.method,
            caption: captionParts.length > 0 ? captionParts.join(' · ') : detail.method,
            ...(detail.frameAttachmentId === undefined ? {} : { frameAttachmentId: detail.frameAttachmentId }),
            ...(detail.targetApp === undefined ? {} : { targetApp: detail.targetApp }),
            ...(detail.targetLabel === undefined ? {} : { targetLabel: detail.targetLabel }),
            ...(detail.timestamp === undefined ? {} : { timestamp: detail.timestamp }),
          })
          await opener.open({
            sessionId,
            surface: detail.surface === 'browser' ? 'browser' : 'desktop',
          })
          if (detail.frameAttachmentId !== undefined) {
            const conversation = optionalService(scope, 'uiConversation')
            if (typeof conversation?.imageUrl === 'function') {
              const url = await conversation.imageUrl(sessionId, {
                attachmentId: detail.frameAttachmentId,
                mediaType: 'image/png',
                bytes: 1,
                width: 1,
                height: 1,
              }).catch(() => undefined)
              if (url !== undefined) model.setFocusedStepFrameImage(detail.callId, url)
            }
          }
        })()
      },
      backToLive: (detail) => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        const sessionId = (detail?.sessionId !== undefined && detail.sessionId !== ''
          ? detail.sessionId as SessionId
          : mounted)
        if (sessionId === undefined) return
        models.get(sessionId)?.clearFocusedStepFrame()
      },
    }

    scope.effect(() => {
      if (typeof globalThis.addEventListener !== 'function') return () => {}
      const onFocus = (event: Event): void => {
        const detail: unknown = Reflect.get(event, 'detail')
        if (!isRecord(detail)) return
        const callId = readOptionalString(detail, 'callId')
        const method = readOptionalString(detail, 'method')
        const rawSurface = detail['surface']
        if (callId === undefined || method === undefined || (rawSurface !== 'browser' && rawSurface !== 'computer')) return
        const sessionId = readOptionalString(detail, 'sessionId')
        const frameAttachmentId = readOptionalString(detail, 'frameAttachmentId')
        const targetApp = readOptionalString(detail, 'targetApp')
        const targetLabel = readOptionalString(detail, 'targetLabel')
        const timestamp = typeof detail['timestamp'] === 'number' ? detail['timestamp'] : undefined
        computerDock.focusFrame({
          callId,
          surface: rawSurface,
          method,
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
          ...(targetApp === undefined ? {} : { targetApp }),
          ...(targetLabel === undefined ? {} : { targetLabel }),
          ...(timestamp === undefined ? {} : { timestamp }),
        })
      }
      const onBackToLive = (event: Event): void => {
        const detail: unknown = Reflect.get(event, 'detail')
        if (!isRecord(detail)) {
          computerDock.backToLive()
          return
        }
        const sessionId = readOptionalString(detail, 'sessionId')
        const callId = readOptionalString(detail, 'callId')
        computerDock.backToLive({
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(callId === undefined ? {} : { callId }),
        })
      }
      globalThis.addEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocus)
      globalThis.addEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackToLive)
      return () => {
        globalThis.removeEventListener(COMPUTER_DOCK_FOCUS_FRAME_EVENT, onFocus)
        globalThis.removeEventListener(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, onBackToLive)
      }
    }, 'environment-view: computer-dock dom bridge')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title', key: ENVIRONMENT_ID, locale: NS,
      inject: (sessionId): Pick<EnvironmentTabInjected, 'hooks'> => ({ hooks: { view: getOrCreateModel(sessionId).state } }),
    }, EnvironmentTitle)), 'environment-view: title')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: ENVIRONMENT_ID, locale: NS,
      inject: (sessionId): EnvironmentTabInjected => {
        const model = getOrCreateModel(sessionId)
        return {
          model,
          hooks: { view: model.state },
          sshProfiles: resolveSshProfilesRemote(scope),
          onSetDockExpanded: applyDockWidth,
          onClose: () => {
            applyDockWidth(false)
            const sr = scope.sidebarRight as {
              tabsIn?: (id: SessionId) => readonly { readonly id: string; readonly kind: string }[]
              closeIn?: (id: SessionId, tabId: never) => void
              isExpanded?: () => boolean
              toggleExpanded?: () => void
            }
            const envTabs = typeof sr.tabsIn === 'function'
              ? sr.tabsIn(sessionId).filter(tab => tab.kind === ENVIRONMENT_KIND)
              : []
            if (envTabs.length > 0 && typeof sr.closeIn === 'function') {
              for (const tab of envTabs) sr.closeIn(sessionId, tab.id as never)
              return
            }
            if (typeof sr.isExpanded === 'function' && sr.isExpanded() && typeof sr.toggleExpanded === 'function') {
              sr.toggleExpanded()
            }
          },
          onOpenSidebarTab: (kind) => { scope.sidebarRight.openTabIn(sessionId, kind) },
        }
      },
    }, EnvironmentTab)), 'environment-view: body')
    scope.effect(() => {
      const dynamicSlots = scope.slots as {
        inject(key: never, callback: () => () => void): () => void
        register(options: never, component: typeof EnvironmentTargetPill): () => void
      }
      const injectTargetPill = (
        sessionId: SessionId,
        placement: 'header' | 'composer',
        renderModal: boolean,
      ): EnvironmentTargetPillInjected => {
        const model = getOrCreateModel(sessionId)
        return {
          model,
          sshProfiles: resolveSshProfilesRemote(scope),
          placement,
          renderModal,
          onOpenWorkstation: () => { void opener.open({ sessionId }) },
          setSshModalOpen: (next: boolean) => { sshModalOpen.set(next) },
          hooks: { view: model.state, sshModalOpen },
        }
      }
      const offHeader = dynamicSlots.inject('conversation.session.header.actions' as never, () => dynamicSlots.register({
        name: 'conversation.session.header.actions',
        id: 'environment-target-pill',
        order: -10,
        locale: NS,
        inject: (sessionId: SessionId): EnvironmentTargetPillInjected => injectTargetPill(sessionId, 'header', true),
      } as never, EnvironmentTargetPill))
      const offHeaderChip = dynamicSlots.inject('conversation.session.header.actions' as never, () => dynamicSlots.register({
        name: 'conversation.session.header.actions',
        id: 'computer-dock-header-chip',
        order: -8,
        locale: NS,
        inject: (sessionId: SessionId): ComputerDockHeaderChipInjected => {
          const model = getOrCreateModel(sessionId)
          return {
            model,
            onOpenDock: () => {
              model.setDockSize('docked')
              applyDockWidth(false)
              void opener.open({ sessionId })
            },
            hooks: { view: model.state },
          }
        },
      } as never, ComputerDockHeaderChip as never))
      const offSettings = dynamicSlots.inject('settings.section' as never, () => dynamicSlots.register({
        name: 'settings.section',
        id: 'computer-use',
        order: 25,
        label: () => t('settings.sectionTitle'),
        locale: NS,
        inject: (): ComputerUseSettingsInjected => ({
          remote,
          hooks: { mountedSession: scope.sidebarRight.mounted },
          resolveSessionId: resolveTargetSessionId,
          onOpenSystemSettings: (permission) => {
            void desktopCarrier.bridge?.openPermissionSettings?.(permission)
          },
          onTryFullScreen: () => {
            void screenSessionEntry.open({ source: 'settings-try-it' })
          },
        }),
      } as never, ComputerUseSettingsSection as never))
      return () => { offSettings(); offHeaderChip(); offHeader() }
    }, 'environment-view: header, composer, and computer-use settings')
    scope.inject(['shortcuts' as never], (shortcutScope) => {
      const raw: unknown = shortcutScope.get('shortcuts' as string)
      if (typeof raw !== 'object' || raw === null || !('register' in raw) || typeof raw.register !== 'function') return
      const shortcuts = raw as ShortcutsServiceLike
      const activeModel = (): EnvironmentViewModel | undefined => {
        const mounted = scope.sidebarRight.mounted.getSnapshot()
        return mounted === undefined ? undefined : getOrCreateModel(mounted)
      }
      const toggleCommand: ShortcutCommandRegistrationLike = {
        id: 'computer.dock.toggle',
        label: () => t('dockSize.shortcutToggle'),
        aliases: ['computer', 'dock', 'workstation'],
        defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.toggle,
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => ({
          status: 'handled',
          run: () => {
            const current = activeModel()
            if (current === undefined) {
              void opener.open()
              return
            }
            const before = current.state.getSnapshot().dockSize
            current.cycleDockSize()
            const after = current.state.getSnapshot().dockSize
            applyDockWidth(after === 'expanded')
            if (before === 'chip') void opener.open()
          },
        }),
      }
      shortcutScope.effect(() => {
        const disposers: Array<() => void> = []
        try {
          disposers.push(shortcuts.register(toggleCommand))
        } catch (conflictError) {
          // If pane.split already holds Mod+Shift+\ in ui-sidebar-right, register unbound until pane.split releases it.
          if (conflictError instanceof Error && conflictError.message.includes('Conflicting shortcut defaults')) {
            disposers.push(shortcuts.register({ ...toggleCommand, defaults: {} }))
          } else {
            throw conflictError
          }
        }
        disposers.push(shortcuts.register({
          id: 'computer.desk.previous',
          label: () => t('dockSize.shortcutPrevDesk'),
          aliases: ['desk', 'computer', 'previous'],
          defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.previousDesk,
          regions: ['page'],
          modals: [],
          resolve: () => {
            const current = activeModel()
            if (current === undefined || (current.state.getSnapshot().desks?.desks.length ?? 0) < 2) {
              return { status: 'pass' }
            }
            return { status: 'handled', run: () => { current.stepDesk(-1) } }
          },
        }))
        disposers.push(shortcuts.register({
          id: 'computer.desk.next',
          label: () => t('dockSize.shortcutNextDesk'),
          aliases: ['desk', 'computer', 'next'],
          defaults: COMPUTER_DOCK_SHORTCUT_DEFAULTS.nextDesk,
          regions: ['page'],
          modals: [],
          resolve: () => {
            const current = activeModel()
            if (current === undefined || (current.state.getSnapshot().desks?.desks.length ?? 0) < 2) {
              return { status: 'pass' }
            }
            return { status: 'handled', run: () => { current.stepDesk(1) } }
          },
        }))
        return () => { for (const dispose of disposers.reverse()) dispose() }
      }, 'environment-view: dock shortcuts')
    })
    scope.inject(['commandPalette' as never], (paletteScope) => {
      const raw: unknown = paletteScope.get('commandPalette' as string)
      if (typeof raw !== 'object' || raw === null || !('registerProvider' in raw) || typeof raw.registerProvider !== 'function') return
      const palette = raw as CommandPaletteLike
      paletteScope.effect(() => palette.registerProvider(() => [
        {
          id: 'command:connect-ssh',
          title: t('palette.connectSsh'),
          section: 'commands',
          keywords: ['ssh', 'remote', 'host', 'connect', 'server'],
          onSelect: () => { sshModalOpen.set(true) },
        },
        {
          id: 'command:open-workstation',
          title: t('palette.openWorkstation'),
          section: 'commands',
          keywords: ['workstation', 'environment', 'browser', 'desktop', 'cua'],
          onSelect: () => { void opener.open() },
        },
      ]), 'environment-view: command palette')
    })
    scope.effect(() => scope.reflect.provide('environmentViewTab', opener), 'environment-view: opener')
    scope.effect(() => scope.reflect.provide('screenSessionEntry', screenSessionEntry), 'environment-view: screen-session-entry')
    scope.effect(() => scope.reflect.provide('computerDock', computerDock), 'environment-view: computer-dock')
  })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
