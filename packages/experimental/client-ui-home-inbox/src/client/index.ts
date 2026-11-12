/** Browser entry of the Home and Inbox pages. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as homeInject, registerHome } from '../home/mount.ts'

export type { HomeKey } from '../home/locales.ts'
export type { HomePort } from '../home/port.ts'
export { Home, type HomeInjected, type HomeProps } from '../home/Home.tsx'

/** Required browser services: the union of every page this package registers. */
export const inject = [...homeInject]

/**
 * Register every page of this package on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerHome(ctx)
}
