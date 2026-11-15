/** Browser entry: the Goals page, the dashboard page, the signal radar, the automation editor, and the app center card. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'
import { pagesInject, registerPages } from './pages.ts'

export type { SignalsKey } from '../signals/locales.ts'
export type { SignalsPort } from '../signals/port.ts'
export { Signals, type SignalsInjected, type SignalsProps } from '../signals/Signals.tsx'
export { AppCenter, type AppCenterInjected, type AppCenterProps } from '../app-center/AppCenter.tsx'

/** Client Remote loader and the services used by the registered pages. */
export const inject = ['remote', ...pagesInject.filter(key => !key.startsWith('remote.'))]

/**
 * Mount the generated Host methods before registering browser pages.
 * @param ctx - browser plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(remote)
  registerPages(ctx)
}
