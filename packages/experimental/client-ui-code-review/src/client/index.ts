/**
 * Browser entry of the Code review page: mounts the `codeReview` Remote, registers the main page, its sidebar row and
 * count, and follows the member lease and the network.
 */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { CUSTOMIZE_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import type { Crumb, MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import codeReviewRemote from '@moonweaveai/orsus-experimental-code-review/remote'
import { CodeReviewPage } from './CodeReviewPage.tsx'
import { CodeReviewController } from './controller.ts'
import { en, zh } from './locales.ts'
import { mcpCodeAccounts } from './mcp-accounts.ts'
import { CodeReviewBadge, CodeReviewIcon } from './nav.tsx'

/** Main panel id of the page. */
export const CODE_REVIEW_PANEL_ID = 'code-review' as MainPanelId

/** Locale namespace of the page. */
export const NS = 'codeReview'

/** Services the page needs before it can register. */
/** The shared store read by a kind another package declares. */
interface PluginStore {
  view(kind: string): KindView
  load(kind: string): Promise<void>
  subscribe(listener: () => void): () => void
}

export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'remote', 'uiSpaceMemberAccess']

function register(ctx: Context): void {
  const t = ctx.locale.bind(NS)
  const controller = new CodeReviewController({
    api: ctx.remote.codeReview,
    viewedStorage: 'code-review.viewed',
    openSession: (sessionId) => {
      const workspace = kit.optionalService(ctx, 'uiWorkspace') as { readonly openSession?: (id: string) => void } | undefined
      workspace?.openSession?.(sessionId)
      ctx.layout.selectPanel(null)
    },
  })
  const access = ctx.uiSpaceMemberAccess
  const connect = (app?: string): void => {
    window.location.hash = app === undefined ? '#/plugins?purpose=code-devtools' : `#/plugins/${app}`
    ctx.layout.selectPanel(CUSTOMIZE_PANEL_ID)
  }

  ctx.effect(() => {
    let lease = access.getSnapshot().signal
    const follow = (): void => {
      const next = access.getSnapshot().signal
      if (next === lease) return
      lease = next
      controller.reset()
      if (next !== undefined) void controller.loadList()
    }
    const network = (): void => { controller.setOnline(navigator.onLine) }
    // Another window may have changed reviews; read the count again when this one is looked at.
    const shown = (): void => { if (document.visibilityState === 'visible' && lease !== undefined) void controller.loadList() }
    const unsubscribe = access.subscribe(follow)
    window.addEventListener('online', network)
    window.addEventListener('offline', network)
    document.addEventListener('visibilitychange', shown)
    network()
    if (lease !== undefined) void controller.loadList()
    return () => {
      unsubscribe()
      window.removeEventListener('online', network)
      window.removeEventListener('offline', network)
      document.removeEventListener('visibilitychange', shown)
      controller.dispose()
    }
  }, 'client-ui-code-review: member and network')

  ctx.inject(['workspaceStore'], (scope) => {
    scope.effect(() => {
      // The Plugins page declares this kind; only the fields `mcpCodeAccounts` checks are read.
      const store = scope.workspaceStore as PluginStore
      const read = (): void => { controller.setLinked(mcpCodeAccounts(store.view('plugin').items)) }
      const stop = store.subscribe(read)
      void store.load('plugin')
      read()
      return stop
    }, 'client-ui-code-review: MCP code servers')
  })

  const help = kit.memberPageHelp(name => (typeof ctx.get === 'function' ? kit.optionalService(ctx, name) : undefined))
  const Page = kit.memberPage(access, CodeReviewPage, () => t('error.unauthenticated'), help)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: CODE_REVIEW_PANEL_ID, locale: NS,
    inject: () => ({ hooks: { model: controller.source }, commands: controller, connect }),
  }, Page))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: CODE_REVIEW_PANEL_ID, order: 35, locale: NS, label: () => t('title'),
  }, CodeReviewIcon))
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: CODE_REVIEW_PANEL_ID, locale: NS,
    inject: () => ({ hooks: { model: controller.source } }),
  }, CodeReviewBadge))

  const crumbs = createSnapshotStore<readonly Crumb[]>([{ id: CODE_REVIEW_PANEL_ID, label: t('title') }])
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => { crumbs.set([{ id: CODE_REVIEW_PANEL_ID, label: t('title') }]) })
    const unregister = ctx.breadcrumbs.register(CODE_REVIEW_PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'client-ui-code-review: breadcrumbs')
}

/**
 * Mount the Remote, then register the page once its namespace exists.
 * @param ctx - client context carrying the Remote face.
 * @returns the disposer of the Remote contribution; the page is released with its own scope.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-code-review: dictionaries')
  const unmount = await ctx.remote.$mount(codeReviewRemote)
  ctx.inject(['remote.codeReview'], (scope) => { register(scope) })
  return unmount
}
