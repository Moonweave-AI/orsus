/**
 * Agent binding vocabulary: binding modes, the charter `environment` section, and the
 * facts logged by `environment/bound` and `environment/changed`. Contains only types and
 * constants so Client programs can import it.
 * @module @moonweaveai/dsh-experimental-environment/binding-types
 */

import type { EnvironmentId } from './ids.ts'
import type { EnvironmentIsolation, EnvironmentOwner, EnvironmentRequest } from './types.ts'

/** Binding modes in the order the Agents settings list them. */
export const ENVIRONMENT_BINDING_MODES = ['own', 'project', 'host', 'ephemeral'] as const

/**
 * How an Agent obtains its environment.
 * `own` leases the environment owned by the resident (or, without one, the Session) and keeps it after the Session ends.
 * `project` leases the environment shared by every Agent of one project.
 * `host` leases the built-in `host` provider's environment, which is the Host's own world.
 * `ephemeral` leases an environment owned by the Session that is meant to end with it; teammates use it.
 */
export type EnvironmentBindingMode = (typeof ENVIRONMENT_BINDING_MODES)[number]

/** Whether a string names an {@link EnvironmentBindingMode}. */
export function isEnvironmentBindingMode(value: string): value is EnvironmentBindingMode {
  return (ENVIRONMENT_BINDING_MODES as readonly string[]).includes(value)
}

/**
 * The `environment` section of a resident charter, and the request of a work Session binding.
 * `request` carries overrides for {@link EnvironmentRequest}; fields it omits are filled by `resolve()`.
 * `provider` and `providers` are ignored in `host` mode, which always selects the `host` provider.
 */
export interface EnvironmentBindingSection {
  /** How the Agent obtains its environment. */
  readonly mode: EnvironmentBindingMode
  /** Request overrides: provider, image, resources, network policy, and lifecycle timers. */
  readonly request?: EnvironmentRequest | undefined
}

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
}

/** Payload of the `environment/bound` Session event. */
export interface EnvironmentBoundData extends EnvironmentFacts {
  /** Mode that selected the environment. */
  readonly mode: EnvironmentBindingMode
  /** What started this binding. */
  readonly source: EnvironmentBindingSource
  /** Principal owning the environment. */
  readonly owner: EnvironmentOwner
}

/** Why a binding changed after it was logged. */
export type EnvironmentChangeReason = 'command' | 'charter' | 'released'

/** Payload of the `environment/changed` Session event. */
export interface EnvironmentChangedData {
  /** Why the binding changed. */
  readonly reason: EnvironmentChangeReason
  /** Binding that ended at this turn boundary. */
  readonly previous: EnvironmentBoundData
  /** Binding that applies from now on; absent when the Agent returned to its ordinary Host world. */
  readonly current?: EnvironmentBoundData | undefined
}
