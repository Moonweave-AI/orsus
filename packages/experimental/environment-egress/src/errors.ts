/**
 * Typed structured errors raised by `ctx.egress`, the credential gateway,
 * the SNI/DNS forward proxy, and credentialed git remotes.
 * Error messages never include credential values or Host filesystem paths.
 * @module @moonweaveai/cantilune-experimental-environment-egress/errors
 */

import type { EgressPosture, EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { EgressErrorCode } from './types.ts'

/** Structured diagnostic fields attached to an {@link EgressError}. */
export interface EgressErrorOptions extends ErrorOptions {
  /** Target environment id, when scoped to one environment. */
  readonly environmentId?: EnvironmentId | undefined
  /** Service name involved in a gateway or credential refusal, when applicable. */
  readonly service?: string | undefined
  /** Normalized domain or target host involved in a refusal, when applicable. */
  readonly domain?: string | undefined
  /** Effective egress posture at refusal time, when applicable. */
  readonly posture?: EgressPosture | undefined
  /** Whether the environment was tainted at refusal time, when applicable. */
  readonly tainted?: boolean | undefined
  /** Expected compare-and-swap revision on `EGRESS_CONFLICT`. */
  readonly expectedRevision?: number | undefined
  /** Observed stored revision on `EGRESS_CONFLICT`. */
  readonly actualRevision?: number | undefined
}

/**
 * Structured failure raised by `ctx.egress`.
 * Serializes safely to model-visible tool results without disclosing secrets or Host paths.
 */
export class EgressError extends HarnessError {
  declare readonly code: EgressErrorCode
  /** Target environment id, or `undefined` when not scoped to one environment. */
  readonly environmentId: EnvironmentId | undefined
  /** Gateway service name, or `undefined` when not a service request. */
  readonly service: string | undefined
  /** Normalized domain involved in the failure, or `undefined`. */
  readonly domain: string | undefined
  /** Effective egress posture at failure time, or `undefined`. */
  readonly posture: EgressPosture | undefined
  /** Whether the environment was tainted at failure time, or `undefined`. */
  readonly tainted: boolean | undefined
  /** Expected CAS revision on `EGRESS_CONFLICT`, or `undefined`. */
  readonly expectedRevision: number | undefined
  /** Actual stored CAS revision on `EGRESS_CONFLICT`, or `undefined`. */
  readonly actualRevision: number | undefined

  /**
   * @param message - model-safe actionable summary containing no secrets or Host paths.
   * @param code - stable failure code (`EGRESS_DENIED`, `CREDENTIAL_NOT_GRANTED`, etc.).
   * @param options - optional structured diagnostic context and cause.
   */
  constructor(message: string, code: EgressErrorCode, options?: EgressErrorOptions) {
    super(message, code, options)
    this.name = 'EgressError'
    this.environmentId = options?.environmentId
    this.service = options?.service
    this.domain = options?.domain
    this.posture = options?.posture
    this.tainted = options?.tainted
    this.expectedRevision = options?.expectedRevision
    this.actualRevision = options?.actualRevision
  }
}

/** Model-safe JSON error payload returned by the gateway and forward proxy. */
export interface EgressErrorPayload {
  /** Wrapped error descriptor. */
  readonly error: {
    /** Machine-routable error code. */
    readonly code: EgressErrorCode
    /** Model-safe summary containing no credential values or Host paths. */
    readonly message: string
    /** Gateway service name, when applicable. */
    readonly service?: string | undefined
    /** Normalized target domain, when applicable. */
    readonly domain?: string | undefined
    /** Effective egress posture, when applicable. */
    readonly posture?: EgressPosture | undefined
    /** Whether the environment was tainted, when applicable. */
    readonly tainted?: boolean | undefined
  }
}

/**
 * Format an {@link EgressError} into a model-safe HTTP JSON body without leaking causes, stack traces,
 * credential values, or Host paths.
 * @param error - structured egress error.
 * @returns plain JSON-serializable payload.
 */
export function toEgressErrorPayload(error: EgressError): EgressErrorPayload {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.service === undefined ? {} : { service: error.service }),
      ...(error.domain === undefined ? {} : { domain: error.domain }),
      ...(error.posture === undefined ? {} : { posture: error.posture }),
      ...(error.tainted === undefined ? {} : { tainted: error.tainted }),
    },
  }
}
