/**
 * Resident, workforce, and credential-grant services for egress tests: the real workforce admission and grant
 * ledger over in-memory state, a resident registry and freeze control backed by plain sets, and a resident-owned
 * environment record.
 */

import type { Context } from '@moonweaveai/cordis'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentId,
  ImageRef,
  openEnvironmentDomain,
  type EnvironmentRecord,
} from '@moonweaveai/cantilune-experimental-environment'
import {
  ResidentId,
  type ResidentControlService,
  type ResidentService,
  type ResidentState,
  type ResidentView,
} from '@moonweaveai/cantilune-experimental-resident'
import {
  credentialGrantDomainSpec,
  ResidentCredentialGrantLedger,
  WorkforceAdmission,
  type ApprovalRef,
  type WorkforceRecord,
  type WorkforceService,
  type WorkforceState,
} from '@moonweaveai/cantilune-experimental-workforce'
import type { BootedEgressHarness } from './harness.ts'

const APPROVAL: ApprovalRef = { kind: 'human', principal: 'owner', requestId: 'approval', at: new Date(1000) }

/** Mutable resident-side state a test flips to revoke, freeze, archive, or offboard a resident. */
export interface ResidentWorld {
  readonly residentId: ResidentId
  readonly environmentId: EnvironmentId
  readonly ledger: ResidentCredentialGrantLedger
  readonly admission: WorkforceAdmission
  /** Resident states by id; an id without an entry does not exist. */
  readonly states: Map<string, ResidentState>
  readonly frozen: Set<string>
  readonly workforce: Map<string, WorkforceState>
}

/** Options selecting which resident-side services the world mounts. */
export interface ResidentWorldOptions {
  /** Mount the `residents` registry; defaults to true. */
  readonly residents?: boolean | undefined
}

function environmentRecord(id: EnvironmentId, residentId: ResidentId): EnvironmentRecord {
  return {
    id,
    owner: { kind: 'resident', id: residentId },
    provider: 'host',
    isolation: 'same-world',
    image: ImageRef(`registry.test/base@sha256:${'a'.repeat(64)}`),
    volumes: [],
    network: { posture: 'balanced' },
    resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
    state: 'stopped',
    revision: 1,
    createdAt: 1,
    idleSuspendMinutes: 30,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    createdBy: { kind: 'human', id: 'tester' },
  }
}

/**
 * Mount a resident-owned environment and the resident, workforce, and grant services on `harness.ctx`.
 * @param harness - booted egress harness whose context receives the services.
 * @param environmentId - id of the resident-owned environment record to store.
 * @param residentId - owning resident, active and holding no grant yet.
 * @param options - which services to mount.
 * @returns the state the test mutates.
 */
export async function mountResidentWorld(
  harness: BootedEgressHarness,
  environmentId: EnvironmentId,
  residentId: ResidentId,
  options: ResidentWorldOptions = {},
): Promise<ResidentWorld> {
  const ctx: Context = harness.ctx
  const environments = await openEnvironmentDomain(ctx.storageDomain)
  await environments.transaction((tx) => { tx.table('environments').put(environmentId, environmentRecord(environmentId, residentId)) })
  await environments.close()
  await ctx.plugin(createEnvironmentPlugin({ clock: harness.clock }), EnvironmentConfig({}))

  const grants = await ctx.storageDomain.open(credentialGrantDomainSpec)
  ctx.effect(() => () => grants.close())
  const ledger = new ResidentCredentialGrantLedger(grants, () => 1000)
  const states = new Map<string, ResidentState>([[residentId, 'active']])
  const frozen = new Set<string>()
  const workforce = new Map<string, WorkforceState>([[residentId, 'active']])

  const registry: Pick<ResidentService, 'get'> = {
    get: id => states.has(id) ? { id, state: states.get(id) } as ResidentView : undefined,
  }
  const controls: Pick<ResidentControlService, 'isResidentFrozen'> = { isResidentFrozen: id => frozen.has(id) }
  const records: Pick<WorkforceService, 'record' | 'assembling'> = {
    record: id => workforce.has(id) ? { state: workforce.get(id) } as WorkforceRecord : undefined,
    assembling: () => false,
  }
  const admission = new WorkforceAdmission(records)

  if (options.residents !== false) ctx.provide('residents', registry as ResidentService)
  ctx.provide('residentControls', controls as ResidentControlService)
  ctx.provide('workforceAdmission', admission)
  ctx.provide('workforceCredentialGrants', ledger)
  return { residentId, environmentId, ledger, admission, states, frozen, workforce }
}

/**
 * Issue the resident an active grant for `credential`.
 * @param world - mounted resident world.
 * @param credential - credential name to grant.
 */
export async function grantCredential(world: ResidentWorld, credential: string): Promise<void> {
  await world.ledger.issue(world.residentId, credential, APPROVAL)
}
