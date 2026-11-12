/** Browser entry of the Home and Inbox pages. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as homeInject, registerHome } from '../home/mount.ts'
import { inject as inboxInject, registerInbox } from '../inbox/mount.ts'
import { inject as plannerInject, registerPlanner } from '../planner/mount.ts'

export type { HomeKey } from '../home/locales.ts'
export type { HomePort } from '../home/port.ts'
export { Home, type HomeInjected, type HomeProps } from '../home/Home.tsx'
export type { InboxKey } from '../inbox/locales.ts'
export type { InboxPort } from '../inbox/port.ts'
export { Inbox, type InboxInjected, type InboxProps } from '../inbox/Inbox.tsx'
export type { PlannerKey } from '../planner/locales.ts'
export type { PlannerPort } from '../planner/port.ts'
export { Planner, type PlannerInjected, type PlannerProps } from '../planner/Planner.tsx'

/** Required browser services: the union of every page this package registers. */
export const inject = [...homeInject, ...inboxInject.filter(service => !homeInject.includes(service)),
  ...plannerInject.filter(service => !homeInject.includes(service) && !inboxInject.includes(service))]

/**
 * Register every page of this package on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerHome(ctx)
  registerInbox(ctx)
  registerPlanner(ctx)
}
