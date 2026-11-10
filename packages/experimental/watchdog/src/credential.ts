/** Dedicated watchdog authorization for its exact Host unary endpoints. */

import { timingSafeEqual } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { ConnectionUnaryPeer } from '@moonweaveai/dsh-client-connection'
import type { PeerScope } from '@moonweaveai/dsh-typert-protocol'
import { MAX_CLOCK_DELAY_MS, type Clock } from '@moonweaveai/dsh-util-time'
import { WatchdogConfigError } from './errors.ts'
import { WATCHDOG_METHODS } from './types.ts'

const TOKEN_PATTERN = /^[a-f0-9]{64}$/
const BEARER_PATTERN = /^Bearer ([a-f0-9]{64})$/

/**
 * Validate the configured credential without including it in errors.
 * @param token - token from the configured environment variable.
 * @throws WatchdogConfigError when the value is missing or malformed.
 */
export function assertWatchdogToken(token: string | undefined): asserts token is string {
  if (token === undefined || !TOKEN_PATTERN.test(token)) {
    throw new WatchdogConfigError('watchdog token must be 32 random bytes encoded as lowercase hexadecimal')
  }
}

/**
 * Resolve and schedule expiry for this credential's private Peer.
 * @param ctx - Host watchdog plugin Context.
 * @param token - dedicated secret verified only by the Host.
 * @param expiresAt - Unix epoch milliseconds from the Host environment.
 * @param clock - Host clock.
 * @returns the Host-only authorization check for the controller.
 */
export function installWatchdogCredential(
  ctx: Context,
  token: string,
  expiresAt: string | undefined,
  clock: Clock,
): (caller: PeerScope) => boolean {
  const expiry = Number(expiresAt)
  const remaining = expiry - clock.now().getTime()
  if (!Number.isSafeInteger(expiry) || remaining <= 0 || remaining > MAX_CLOCK_DELAY_MS) {
    throw new WatchdogConfigError('watchdog token expiry must be a future Unix timestamp in milliseconds within the next 24 days')
  }

  const endpoints = WATCHDOG_METHODS.map(method => `watchdog/${method}`)
  const expected = Buffer.from(token, 'hex')
  // The stored Principal type remains unchanged. This Peer derives authority only
  // from its exact endpoints and the controller's private identity check.
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: endpoints })
  let active = true
  const isCurrent = (): boolean => active && !peer.signal.aborted && clock.now().getTime() < expiry
  const revoke = async (): Promise<void> => {
    active = false
    expected.fill(0)
    await peer.dispose()
  }
  ctx.effect(() => {
    const timer = clock.setTimeout(revoke, remaining)
    return async () => {
      clock.clearTimeout(timer)
      await revoke()
    }
  }, 'watchdog: credential lifetime')
  ctx.connection.rpc.scopeStandaloneUnaryPeer(endpoints, (authorization): ConnectionUnaryPeer | undefined => {
    const presented = BEARER_PATTERN.exec(authorization ?? '')?.[1]
    if (presented === undefined || !isCurrent() || !timingSafeEqual(Buffer.from(presented, 'hex'), expected)) return undefined
    return { peer, isCurrent }
  })
  return caller => caller === peer && isCurrent()
}
