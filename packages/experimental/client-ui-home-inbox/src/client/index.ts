/** Browser entry of the Home page. */

import type { UiHomeCaptureTask } from '../home/captureTask.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { pagesInject, registerPages } from './pages.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Capture a task in the signed-in member’s Space, retaining the caller's retry identity. */
    uiHomeCaptureTask: UiHomeCaptureTask
  }
}

export type { UiHomeCaptureTask }
export { requestValues, requestWords } from '../inbox/request.ts'
export { NS as INBOX_LOCALE_NAMESPACE } from '../inbox/locales.ts'
export type { HomeKey } from '../home/locales.ts'
export { Home, type HomeInjected, type HomeProps } from '../home/Home.tsx'
export {
  AmbientStatusDot, AmbientStatusSvg, type AmbientStatusDotInjected, type AmbientStatusDotProps,
  type AmbientVisualPhase,
} from '../proactive/AmbientStatusDot.tsx'
export {
  ProactiveActivityPanel, type ActivityFilter, type ActivityJumpTarget, type ProactiveActivityPanelProps,
} from '../proactive/ProactiveActivityPanel.tsx'
export {
  AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL, AgentPresenceGlyph, AgentPresencePanel, AgentPresenceTrigger,
  type AgentPresenceBridgeParams, type AgentPresenceBridgeRenderer, type AgentPresencePanelProps,
  type AgentPresenceTriggerInjected, type AgentPresenceTriggerProps,
} from '../proactive/AgentPresencePanel.tsx'
export { proactiveViewOf, type ProactiveView } from '../proactive/outcome.ts'
export {
  startPresenceReporter, type DesktopIdleBridge, type ForegroundWindowState,
  type PresenceReporterHandle, type PresenceReporterOptions,
} from '../proactive/presence-reporter.ts'
export * from '../proactive/types.ts'

/** Services used to register the Home page. */
export const inject = ['slots', 'locale']

/**
 * Register the Home page panel and sidebar entry.
 * @param ctx - Client Context that owns the panels.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.inject(pagesInject, registerPages)
}
