/**
 * Ephemeral environments: provisioned for one Session or probation run, destroyed with their volumes when it ends.
 * @module @moonweaveai/cantilune-experimental-environment/ephemeral
 */

import { EnvironmentError } from './errors.ts'
import type { EnvironmentLease, EnvironmentService } from './host-types.ts'
import type {
  EnvironmentActor,
  EnvironmentLeaseHolder,
  EnvironmentOwner,
  EnvironmentRecord,
  EnvironmentSpec,
} from './types.ts'

/**
 * Actor that provisions ephemeral environments. A record created by this actor is ephemeral: destroying it removes
 * its volumes, and a record a previous process left behind is destroyed when its provider registers again.
 */
export const EPHEMERAL_ACTOR: EnvironmentActor = { kind: 'system', id: 'environment-ephemeral' }

/**
 * Report whether an environment was provisioned as ephemeral.
 * @param record - stored environment record.
 * @returns true when {@link EPHEMERAL_ACTOR} created it.
 */
export function isEphemeralRecord(record: Pick<EnvironmentRecord, 'createdBy'>): boolean {
  return record.createdBy.kind === EPHEMERAL_ACTOR.kind && record.createdBy.id === EPHEMERAL_ACTOR.id
}

/** An ephemeral environment together with the lease that keeps it running. */
export interface EphemeralEnvironment {
  /** Record observed when the lease was granted. */
  readonly record: EnvironmentRecord
  /** Lease held until {@link end}. */
  readonly lease: EnvironmentLease
  /**
   * Release the lease and destroy the environment without keeping its volumes. Concurrent calls share one attempt;
   * a call after a failed attempt tries again, and a call after success does nothing.
   * @returns resolution once the provider instance and its volumes are removed.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` or the provider's failure when removal fails; the
   *   environment record then stays undestroyed so a later attempt or the next start removes it.
   */
  end(): Promise<void>
}

/** The environment operations {@link openEphemeral} calls. */
export type EphemeralEnvironments = Pick<EnvironmentService, 'provision' | 'lease' | 'destroy'>

/**
 * Provision an environment owned by one Session or run, and lease it. When the lease fails the environment is
 * destroyed again before the failure is reported.
 * @param environments - the environment service.
 * @param spec - resolved specification from `environments.resolve()`.
 * @param owner - the Session or run that owns the environment; nothing else reuses it.
 * @param holder - lease holder metadata.
 * @param signal - cancels provisioning, waiting for capacity, and connecting.
 * @returns the environment, which the caller ends exactly once its work is over.
 * @throws EnvironmentError the provision or lease failure, with `cause` listing the cleanup failure when the
 *   half-built environment could not be destroyed.
 */
export async function openEphemeral(
  environments: EphemeralEnvironments,
  spec: EnvironmentSpec,
  owner: EnvironmentOwner,
  holder: EnvironmentLeaseHolder,
  signal?: AbortSignal,
): Promise<EphemeralEnvironment> {
  const record = await environments.provision(spec, owner, EPHEMERAL_ACTOR, signal)
  let lease: EnvironmentLease
  try {
    lease = await environments.lease(record.id, holder, signal)
  } catch (error: unknown) {
    try {
      await environments.destroy(record.id, EPHEMERAL_ACTOR, { keepVolumes: false })
    } catch (cleanupError: unknown) {
      throw new EnvironmentError(
        `Ephemeral environment '${record.id}' failed to start and could not be destroyed; it is destroyed when its provider next registers.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: record.id, provider: record.provider, cause: new AggregateError([error, cleanupError]) },
      )
    }
    throw error
  }
  let ending: Promise<void> | undefined
  const finish = async (): Promise<void> => {
    // Destroying expires the lease, so a failed release only matters when the destroy below also fails.
    const released = await lease.release().then(() => undefined, (error: unknown) => error)
    try {
      await environments.destroy(record.id, EPHEMERAL_ACTOR, { keepVolumes: false })
    } catch (error: unknown) {
      if (released === undefined) throw error
      throw new EnvironmentError(
        `Ephemeral environment '${record.id}' could not be released or destroyed.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: record.id, provider: record.provider, cause: new AggregateError([released, error]) },
      )
    }
  }
  return {
    record,
    lease,
    end: () => {
      ending ??= finish().catch((error: unknown) => {
        ending = undefined
        throw error
      })
      return ending
    },
  }
}
