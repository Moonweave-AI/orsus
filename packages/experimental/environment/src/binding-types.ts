/**
 * Agent binding vocabulary: binding modes, the charter `environment` section, and the
 * facts logged by `environment/bound` and `environment/changed`. Contains only types and
 * constants so Client programs can import it.
 * @module @moonweaveai/orsus-experimental-environment/binding-types
 */

import type { CharterEnvironment } from '@moonweaveai/orsus-experimental-resident/types'
import type { EnvironmentId } from './ids.ts'
import type { EnvironmentIsolation, EnvironmentOwner } from './types.ts'

/** Binding modes in the order the Agents settings list them. */
export const ENVIRONMENT_BINDING_MODES = ['own', 'project', 'host', 'ephemeral'] as const

/**
 * How an Agent obtains its environment.
 * `own` leases the environment owned by the resident (or, without one, the Session) and keeps it after the Session ends.
 * `project` leases the environment shared by every Agent of one project.
 * `host` leases the built-in `host` provider's environment, which is the Host's own world.
 * `ephemeral` leases an environment owned by the Session; it is destroyed with its volumes when the Session's Agent is
 * released or disposed. Teammates use it.
 */
export type EnvironmentBindingMode = (typeof ENVIRONMENT_BINDING_MODES)[number]

/**
 * Whether a string names an {@link EnvironmentBindingMode}.
 * @param value - the string to test.
 * @returns true when `value` is one of the binding modes.
 */
export function isEnvironmentBindingMode(value: string): value is EnvironmentBindingMode {
  return (ENVIRONMENT_BINDING_MODES as readonly string[]).includes(value)
}

/**
 * The `environment` section of a resident charter, and the request of a work Session binding.
 * The resident package owns the stored layout; `request` is assignable to `EnvironmentRequest`.
 */
export type EnvironmentBindingSection = CharterEnvironment

/** What started a binding; `charter` bindings change only by a charter amendment. */
export type EnvironmentBindingSource = 'charter' | 'command' | 'default' | 'inherited' | 'fork'

/** Whether the bound environment offers a virtual display. */
export type EnvironmentDisplay = 'available' | 'unavailable'

/** Egress policy summary shown to the model; domain lists are counted, not copied. */
export interface EnvironmentEgressSummary {
  /** Base egress posture (`'disabled'` means the environment has no network policy of its own). */
  readonly posture: 'balanced' | 'strict' | 'disabled'
  /** Number of explicitly allowed domains. */
  readonly allow: number
  /** Number of explicitly denied domains. */
  readonly deny: number
}

/** Environment facts the model sees; every field is reconstructable from the log. */
export interface EnvironmentFacts {
  /** Bound environment. */
  readonly environmentId: EnvironmentId
  /** Provider kind that runs the environment. */
  readonly provider: string
  /** Isolation boundary of the provider. */
  readonly isolation: EnvironmentIsolation
  /** Digest-pinned image reference, or the host image marker. */
  readonly image: string
  /** Operating system family of the environment (`linux`, `darwin`, `win32`, or `posix`). */
  readonly os: string
  /** Absolute workspace path inside the environment. */
  readonly workspacePath: string
  /** Whether a virtual display is available. */
  readonly display: EnvironmentDisplay
  /** Egress policy summary. */
  readonly egress: EnvironmentEgressSummary
  /** A limit of the environment that the Agent must know before its first command. */
  readonly notice?: string | undefined
}

/** Structured reason an isolated binding degraded gracefully to the Host world. */
export type EnvironmentDegradedReason = 'container-runtime-unavailable' | 'image-missing'

/** Payload of the `environment/bound` Session event. */
export interface EnvironmentBoundData extends EnvironmentFacts {
  /** Mode that selected the environment. */
  readonly mode: EnvironmentBindingMode
  /** What started this binding. */
  readonly source: EnvironmentBindingSource
  /** Principal owning the environment. */
  readonly owner: EnvironmentOwner
  /** Present when an isolated environment request degraded gracefully to the Host world. */
  readonly degradedReason?: EnvironmentDegradedReason | undefined
}

/**
 * Why a binding changed after it was logged. `failed` records that the Agent lost its binding because leasing or
 * mounting the next environment failed, so the Agent's tools no longer run in any environment.
 */
export type EnvironmentChangeReason = 'command' | 'charter' | 'released' | 'failed'

/** Payload of the `environment/changed` Session event. */
export interface EnvironmentChangedData {
  /** Why the binding changed. */
  readonly reason: EnvironmentChangeReason
  /** Binding that ended at this turn boundary, when a previous binding was active. */
  readonly previous?: EnvironmentBoundData | undefined
  /** Binding that applies from now on; absent when the Agent returned to its ordinary Host world or lost its binding. */
  readonly current?: EnvironmentBoundData | undefined
  /** Actionable failure summary when `reason === 'failed'`. */
  readonly failure?: string | undefined
}

/** Live connection status of a Session's execution environment. */
export type EnvironmentConnectionState = 'ready' | 'connecting' | 'failed'

/** Wire projection of a Session's latest environment binding and connection status. */
export interface EnvironmentBindingProjection {
  /** Facts of the newest binding; null once the Session was released or lost its binding. */
  readonly current: EnvironmentBoundData | null
  /** True when the newest record is a change with reason `failed`. */
  readonly failed: boolean
  /** Connection readiness of the Session's target environment. */
  readonly connection: EnvironmentConnectionState
  /** Failure summary when `connection === 'failed'`. */
  readonly failure?: string | undefined
}

/**
 * Latest binding facts of a Session, folded from its `environment/bound`,
 * `environment/changed`, and `working-directory/change` records.
 */
export interface EnvironmentBindingState extends EnvironmentBindingProjection {
  /**
   * Most recent non-`same-world` binding recorded in the Session log, retained for
   * legacy location repair even if a Host binding later overwrote `current`.
   */
  readonly lastRemote: EnvironmentBoundData | null
}
