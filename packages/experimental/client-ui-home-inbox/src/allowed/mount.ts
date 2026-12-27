/** Registration of the "Allowed from now on" list under the permission choice in Settings. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import autonomyRemote from '@moonweaveai/orsus-experimental-autonomy/remote'
import { AllowedAnswers, type AllowedAnswersInjected } from './AllowedAnswers.tsx'
import { en, NS, zh } from './locales.ts'
import { createAllowedAnswers } from './store.ts'

/** Id of the Settings item, which the "Notifications & permissions" page names. */
export const ALLOWED_ANSWERS_ITEM = 'allowed-answers'

/**
 * Register the list while the Host offers its functions.
 * @param ctx - Client Context with `slots`, `locale`, and `remote`.
 */
export async function registerAllowedAnswers(ctx: Context): Promise<void> {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-home-inbox: allowed answers dictionary')
  const unmount = await ctx.remote.$mount(autonomyRemote)
  ctx.effect(() => unmount, 'client-ui-home-inbox: allowed answers remote')
  ctx.inject(['remote.autonomyAllowance'], (scope) => {
    const controller = new AbortController()
    scope.effect(() => () => { controller.abort() }, 'client-ui-home-inbox: allowed answers reads')
    const store = createAllowedAnswers(scope.remote.autonomyAllowance, controller.signal)
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item',
      id: ALLOWED_ANSWERS_ITEM,
      order: 11,
      locale: NS,
      inject: (): AllowedAnswersInjected => ({
        hooks: { answers: store.state },
        load: store.load,
        remove: store.remove,
        language: () => scope.locale.getLocale().active,
      }),
    }, AllowedAnswers))
  })
}
