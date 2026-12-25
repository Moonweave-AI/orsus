/**
 * Host route of the OAuth redirect. The server of the app sends the member's browser here.
 *
 * The route is on the Host's web server and not on the authenticated Connection channel: the browser arrives from
 * another site, so the session cookie (`SameSite=Strict`) is not sent. The one-time `state` of a sign-in that a
 * member started, together with its PKCE verifier, is what admits a request.
 * @module
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-host-webserver'
import { OAUTH_CALLBACK_PATH, type SignInFlows } from './oauth.ts'

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
} as const

/**
 * Mount the redirect route while the Host has a web server.
 * @param ctx - owner of the route.
 * @param signIn - sign-in flows that answer it.
 */
export function mountSignInCallback(ctx: Context, signIn: SignInFlows): void {
  ctx.inject(['webServer'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: OAUTH_CALLBACK_PATH,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { allow: 'GET' })
          res.end()
          return
        }
        const answer = await signIn.callback(new URL(req.url ?? '/', 'http://orsus.invalid'), req.headers['accept-language'])
        res.writeHead(answer.status, PAGE_HEADERS)
        res.end(answer.html)
      },
    }), 'integrations: sign-in redirect route')
  })
}
