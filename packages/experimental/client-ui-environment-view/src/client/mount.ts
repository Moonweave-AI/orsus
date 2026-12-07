/** Remote contribution, tab type, locale, and body registration of the Environment tab. @module */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import { PluginArtworkTerminal } from '@moonweaveai/orsus-client-ui-primitives'
import type { ViewSurface } from '../types.ts'
import { EnvironmentTab, type EnvironmentTabInjected } from './EnvironmentTab.tsx'
import { EnvironmentViewModel, type EnvironmentViewRemote } from './model.ts'
import { resolveSshProfilesRemote } from './ssh-profiles.ts'
import { en, NS, zh } from './locales.ts'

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
    scope.effect(() => () => { for (const model of models.values()) model.dispose(); models.clear() }, 'environment-view: models')
    scope.effect(() => scope.locale.register(NS, { en, zh }), 'environment-view: copy')
    scope.effect(() => scope.sidebarRightTabs.register({
      id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin', title: () => t('title'),
      guide: [{ id: 'open', order: 40, title: () => t('title'), description: () => t('guide.description'), icon: PluginArtworkTerminal }],
    }), 'environment-view: type')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: ENVIRONMENT_ID, locale: NS,
      inject: (sessionId): EnvironmentTabInjected => {
        let model = models.get(sessionId)
        if (model === undefined) {
          model = new EnvironmentViewModel(sessionId, remote, surface, (next) => { surface = next })
          models.set(sessionId, model)
        }
        return { model, hooks: { view: model.state }, sshProfiles: resolveSshProfilesRemote(scope) }
      },
    }, EnvironmentTab)), 'environment-view: body')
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
        scope.uiWorkspace.openSession(sessionId)
        scope.sidebarRight.openTabIn(sessionId, ENVIRONMENT_KIND)
      },
    }
    scope.effect(() => scope.reflect.provide('environmentViewTab', opener), 'environment-view: opener')
  })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
