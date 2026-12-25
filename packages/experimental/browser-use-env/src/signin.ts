/** Hands a page sign-in to the person through the environment view's takeover service. @module */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { SessionId } from '@moonweaveai/orsus-session'
import { BrowserEnvironmentError } from './errors.ts'

/** One Agent's sign-in handoff in the supervised browser. */
export interface PageSignIn {
  /** Pause the Agent's later tool calls and ask the person to sign in. */
  start(): void
  /**
   * Wait until the person hands the browser back.
   * @param signal - cancels the wait.
   * @returns resolution once control returns.
   */
  returned(signal: AbortSignal): Promise<void>
}

interface TakeoverSeam {
  start(agent: Agent, surface: 'browser', viewId: undefined, options: { readonly reason: 'signin' }): unknown
  waitForReturn(sessionId: SessionId, signal: AbortSignal): Promise<void>
}

function isTakeoverSeam(value: unknown): value is TakeoverSeam {
  return typeof value === 'object' && value !== null
    && 'start' in value && typeof value.start === 'function'
    && 'waitForReturn' in value && typeof value.waitForReturn === 'function'
}

/**
 * Build the sign-in handoff of one Agent. Without the environment view nobody can take the browser over.
 * @param ctx - Host Cordis context.
 * @param agent - Agent whose browser shows the sign-in page.
 * @returns the handoff, or `undefined` when no takeover service is mounted.
 * @throws BrowserEnvironmentError `BROWSER_ENV_UNSUPPORTED` when the mounted service cannot start and await a takeover.
 */
export function pageSignIn(ctx: Context, agent: Agent): PageSignIn | undefined {
  const seam: unknown = ctx.get('environmentTakeover')
  if (seam === undefined) return undefined
  if (!isTakeoverSeam(seam)) {
    throw new BrowserEnvironmentError('The environmentTakeover service lacks start or waitForReturn.', 'BROWSER_ENV_UNSUPPORTED')
  }
  return {
    start: () => { seam.start(agent, 'browser', undefined, { reason: 'signin' }) },
    returned: signal => seam.waitForReturn(agent.id, signal),
  }
}
