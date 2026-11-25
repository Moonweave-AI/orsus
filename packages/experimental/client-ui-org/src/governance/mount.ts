/** Connect the generated organization governance Remote to the organization chart. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'
import { Governance } from './Governance.tsx'
import { en, NS, zh } from './locales.ts'

/**
 * Register the Bus board when the browser contribution is available.
 * @param ctx - client context containing locale and slots.
 */
export function registerGovernance(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'org-governance: dictionaries')
  ctx.inject(['remote.orgGovernance'], scope => scope.slots.inject('org.governance', () => scope.slots.register({
    name: 'org.governance',
    locale: NS,
    inject: () => {
      const workspace = scope.get('uiWorkspace')
      return {
        port: scope.remote.orgGovernance,
        openNativeChat: workspace === undefined ? undefined : () => { workspace.startSession() },
      }
    },
  }, Governance)))
}
