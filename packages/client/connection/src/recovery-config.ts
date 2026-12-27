/** Shared validation for Host-configured and browser-local connection recovery. */
import z from '@moonweaveai/schemastery'

/** Timing for generation readiness and automatic reconnection. */
export interface ConnectionRecoveryConfig {
  /** First-retry delay cap in ms; actual delay is 50–100% of the cap. Default: 500. */
  backoffBaseMs?: number
  /** Finite growth factor of at least 1 per failed attempt; 1 keeps a fixed cap. Default: 2. */
  backoffFactor?: number
  /** Maximum retry delay cap in ms; retries continue at this cap. Default: 10000. */
  backoffMaxMs?: number
  /**
   * Delay before reporting a slow handshake, without cancelling it. Default: 3000.
   * Omitted when readiness, failure, cancellation, or the hard deadline occurs first.
   */
  generationReadyWarnMs?: number
  /** Deadline in ms for readiness, including physical connection setup. Default: 15000. */
  generationReadyTimeoutMs?: number
  /**
   * How long a lost connection stays unannounced, so a short interruption shows nothing. `state` keeps reading
   * `connected` that long. Default: 5000.
   */
  lossNoticeMs?: number
  /**
   * A request still without response headers after this long makes the Client check that the Host answers. The request
   * is not cut while the check succeeds; a failed check replaces the connection. Default: 15000.
   */
  requestStallMs?: number
  /** Time such a check, and each request that discards idle connections after a loss, may take. Default: 10000. */
  requestCheckTimeoutMs?: number
  /**
   * A browser timer later than this means the computer slept, and the connection is replaced at once. Keep it above
   * the minute by which a browser may delay timers of a hidden page. 0 turns this off. Default: 90000.
   */
  wakeGapMs?: number
}

// Browsers and Node share this maximum signed 32-bit timer delay.
const MAX_TIMER_MS = 2_147_483_647

/** Schema shared by the Host plugin and the Client's recovery input parser. */
export const ConnectionRecoveryConfigSchema: z<ConnectionRecoveryConfig> = z.object({
  backoffBaseMs: z.natural().min(1).max(MAX_TIMER_MS).default(500),
  backoffFactor: z.number().min(1).max(Number.MAX_VALUE).default(2),
  backoffMaxMs: z.natural().min(1).max(MAX_TIMER_MS).default(10_000),
  generationReadyWarnMs: z.natural().min(1).max(MAX_TIMER_MS).default(3_000),
  generationReadyTimeoutMs: z.natural().min(1).max(MAX_TIMER_MS).default(15_000),
  lossNoticeMs: z.natural().min(0).max(MAX_TIMER_MS).default(5_000),
  requestStallMs: z.natural().min(1).max(MAX_TIMER_MS).default(15_000),
  requestCheckTimeoutMs: z.natural().min(1).max(MAX_TIMER_MS).default(10_000),
  wakeGapMs: z.natural().min(0).max(MAX_TIMER_MS).default(90_000),
})

/**
 * Validate recovery input and supply every timing default before starting work.
 * @param config - Host configuration, page bootstrap data, or direct loop options.
 * @returns validated, complete recovery timing.
 */
export function resolveConnectionConfig(config: unknown = {}): Required<ConnectionRecoveryConfig> {
  const resolved = ConnectionRecoveryConfigSchema(config as ConnectionRecoveryConfig) as Required<ConnectionRecoveryConfig>
  if (!Number.isFinite(resolved.backoffFactor)) {
    throw new RangeError('connection recovery backoffFactor must be finite')
  }
  return resolved
}
