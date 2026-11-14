/** Browser entry: the signal radar. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

export type { SignalsKey } from '../signals/locales.ts'
export type { SignalsPort } from '../signals/port.ts'
export { Signals, type SignalsInjected, type SignalsProps } from '../signals/Signals.tsx'

/** Required browser services. */
export const inject = signalsInject

/**
 * Register the signal radar on the Client Context.
 * @param ctx - browser context with slots, locale, and the `signalsPage` Remote port.
 */
export function apply(ctx: ClientContext): void {
  registerSignals(ctx)
}
