/** Host companion for the Sidebar Browser Client plugin: the page check of the Web carrier and the tab-sharing check. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-connection'
import { handlePageInspect } from './page-inspect.ts'
import { PAGE_INSPECT_PATH, SHARE_CHECK_PATH } from './types.ts'

/** The part of the optional agent browser service this route asks; other compositions have none. */
interface AgentBrowserAccess {
  hostTabReady?(sessionId: string): boolean
}

/**
 * Serve both checks on the authenticated connection while one is mounted.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: PAGE_INSPECT_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: request => handlePageInspect(request),
    }), 'ui-sidebar-browser: page check')
    scope.effect(() => scope.connection.fetch.register({
      path: SHARE_CHECK_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        const browser = ctx.get('browserEnvironment' as string) as AgentBrowserAccess | undefined
        const session = new URL(request.url).searchParams.get('session') ?? ''
        return Promise.resolve(Response.json({ usable: browser?.hostTabReady?.(session) === true },
          { headers: { 'Cache-Control': 'private, no-store' } }))
      },
    }), 'ui-sidebar-browser: tab sharing check')
  })
}
