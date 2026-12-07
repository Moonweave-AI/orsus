/** Typed watchdog calls over the SDK's standalone Host unary transport. */

import type { ZodType } from 'zod'
import { createHostUnaryClient } from '@moonweaveai/orsus-client-connection'
import { WatchdogTransportError } from './errors.ts'
import { responseSchemas } from './wire.ts'
import type { WatchdogControlApi, WatchdogHostClient, WatchdogMethod } from './types.ts'

/** Monitor-side connection settings for the watchdog service. */
export interface WatchdogHostClientOptions {
  /** Local Host HTTP(S) origin. */
  readonly url: string
  /** Dedicated watchdog credential. */
  readonly token: string
  /** Per-call deadline in milliseconds. */
  readonly timeoutMs: number
}

/**
 * Connect the monitor to the Host's watchdog Gateway endpoints.
 * @param options - local Host origin, credential, and call deadline.
 * @returns watchdog client that validates each Gateway result.
 */
export function createWatchdogHostClient(options: WatchdogHostClientOptions): WatchdogHostClient {
  const transport = createHostUnaryClient({
    url: options.url,
    authorization: `Bearer ${options.token}`,
    timeoutMs: options.timeoutMs,
  })
  async function call<M extends WatchdogMethod>(
    method: M,
    request?: Parameters<NonNullable<WatchdogControlApi[M]>>[0],
  ): Promise<Awaited<ReturnType<NonNullable<WatchdogControlApi[M]>>>> {
    let result: Awaited<ReturnType<typeof transport.call>>
    try {
      result = await transport.call(`watchdog/${method}`, request === undefined ? {} : { request })
    } catch (error) {
      throw new WatchdogTransportError(method, 'Host request failed', { cause: error })
    }
    if (!result.ok) throw new WatchdogTransportError(method, `Gateway refused the call (${result.error.code})`)
    const schema: ZodType<Awaited<ReturnType<NonNullable<WatchdogControlApi[M]>>>> = responseSchemas[method]
    const parsed = schema.safeParse(result.value)
    if (!parsed.success) throw new WatchdogTransportError(method, 'Host answered with an unexpected result', { cause: parsed.error })
    return parsed.data
  }

  return {
    heartbeat: () => call('heartbeat'),
    queryCapabilities: () => call('queryCapabilities'),
    queryActiveTurns: () => call('queryActiveTurns'),
    queryDutyLedger: request => call('queryDutyLedger', request),
    queryBudgetRates: request => call('queryBudgetRates', request),
    cancelTurn: request => call('cancelTurn', request),
    freezeThread: request => call('freezeThread', request),
    pauseAdmissions: request => call('pauseAdmissions', request),
    lowerAutonomy: request => call('lowerAutonomy', request),
    notify: request => call('notify', request),
    enforceFreezeThread: request => call('enforceFreezeThread', request),
    enforceLowerAutonomy: request => call('enforceLowerAutonomy', request),
    deliverNotification: request => call('deliverNotification', request),
    queryEnvironments: request => call('queryEnvironments', request),
    suspendEnvironment: request => call('suspendEnvironment', request),
  }
}
