/** Header path of a page: the page's own name after the Space root the shell shows. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { Crumb, MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'

/**
 * Register the one-crumb path of a main panel and keep it current with the locale.
 * @param ctx - Client Context that owns the registration and provides `breadcrumbs` and `locale`.
 * @param panelId - the page's main panel.
 * @param label - read the page's localized name.
 */
export function registerPagePath(ctx: ClientContext, panelId: MainPanelId, label: () => string): void {
  const derive = (): readonly Crumb[] => [{ id: panelId, label: label() }]
  let current = derive()
  const listeners = new Set<() => void>()
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => {
      current = derive()
      for (const listener of listeners) listener()
    })
    const withdraw = ctx.breadcrumbs.register(panelId, {
      getSnapshot: () => current,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    })
    return () => { stop(); withdraw() }
  }, `client-ui-comms: ${panelId} path`)
}
