/** Remote contribution, tab type, locale, and body registration of the Environment tab. @module */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import { PluginArtworkTerminal } from '@moonweaveai/orsus-client-ui-primitives'
import type { ViewSurface } from '../types.ts'
import { ComputerUseSettingsSection, type ComputerUseSettingsInjected } from './ComputerUseSettings.tsx'
import { EnvironmentTab, type EnvironmentTabInjected } from './EnvironmentTab.tsx'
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
      id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin', title: () => t('title'),
      guide: [{ id: 'open', order: 40, title: () => t('title'), description: () => t('guide.description'), icon: PluginArtworkTerminal }],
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
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: ENVIRONMENT_ID, locale: NS,
      inject: (sessionId): EnvironmentTabInjected => {
        const model = getOrCreateModel(sessionId)
        return {
          model,
          hooks: { view: model.state },
          sshProfiles: resolveSshProfilesRemote(scope),
          onClose: () => {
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
      const offComposer = dynamicSlots.inject('conversation.input.left' as never, () => dynamicSlots.register({
        name: 'conversation.input.left',
        id: 'environment-target-pill-composer',
        order: -5,
        locale: NS,
        inject: (sessionId: SessionId): EnvironmentTargetPillInjected => injectTargetPill(sessionId, 'composer', false),
      } as never, EnvironmentTargetPill))
      const offSettings = dynamicSlots.inject('settings.section' as never, () => dynamicSlots.register({
        name: 'settings.section',
        id: 'computer-use',
        order: 25,
        label: () => t('settings.sectionTitle'),
        locale: NS,
        inject: (): ComputerUseSettingsInjected => ({
          remote,
          resolveSessionId: async () => scope.sidebarRight.mounted.getSnapshot() ?? await scope.sidebarRight.resolveOrCreateSession(),
        }),
      } as never, ComputerUseSettingsSection as never))
      return () => { offSettings(); offComposer(); offHeader() }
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
            const next = current.state.getSnapshot().dockSize
            current.cycleDockSize()
            if (next === 'chip') void opener.open()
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
  })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
