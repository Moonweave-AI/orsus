/** Browser entry of the Home and Inbox pages. */

import type { UiHomeCaptureTask } from '../home/capture.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-home-inbox/remote'
import { pagesInject, registerPages } from './pages.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Capture a task in the signed-in member’s Space, retaining the caller's retry identity. */
    uiHomeCaptureTask: UiHomeCaptureTask
  }
}

export type { UiHomeCaptureTask }
export type { HomeKey } from '../home/locales.ts'
export type { HomePort } from '../home/port.ts'
export { Home, type HomeInjected, type HomeProps } from '../home/Home.tsx'
export type { InboxKey } from '../inbox/locales.ts'
export type { InboxPort } from '../inbox/port.ts'
export { Inbox, type InboxInjected, type InboxProps } from '../inbox/Inbox.tsx'
export type { PlannerKey } from '../planner/locales.ts'
export type { PlannerPort } from '../planner/port.ts'
export { Planner, type PlannerInjected, type PlannerProps } from '../planner/Planner.tsx'
export type { PlannerCalendar, PlannerCalendarProps } from '../planner/mount.ts'
export type { PlannerMode } from '../planner/model.ts'

/** Services used to mount the generated methods and register the pages. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mount the generated Remote contribution before making the pages available.
 * @param ctx - Client Context that owns the Remote methods and panels.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.remote.$mount(remote)
  await ctx.inject(pagesInject, registerPages)
}
