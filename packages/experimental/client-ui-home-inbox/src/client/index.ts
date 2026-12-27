/** Browser entry of the Home page. */

import type { UiHomeCaptureTask } from '../home/captureTask.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerAllowedAnswers } from '../allowed/mount.ts'
import { pagesInject, registerPages } from './pages.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Capture a task in the signed-in member’s Space, retaining the caller's retry identity. */
    uiHomeCaptureTask: UiHomeCaptureTask
  }
}

export type { UiHomeCaptureTask }
export { requestValues, requestWords, withSandboxWords } from '../inbox/request.ts'
export { NS as INBOX_LOCALE_NAMESPACE } from '../inbox/locales.ts'
export type { HomeKey } from '../home/locales.ts'
export { Home, type HomeInjected, type HomeProps } from '../home/Home.tsx'
export {
  startPresenceReporter, type DesktopIdleBridge, type ForegroundWindowState,
  type PresenceReporterHandle, type PresenceReporterOptions, type PresenceReportSample,
} from '../home/presence-reporter.ts'

/** Services used to register the Home page. */
export const inject = ['slots', 'locale']

/**
 * Register the Home page panel and sidebar entry.
 * @param ctx - Client Context that owns the panels.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  void ctx.inject(['remote'], registerAllowedAnswers)
  await ctx.inject(pagesInject, registerPages)
}
