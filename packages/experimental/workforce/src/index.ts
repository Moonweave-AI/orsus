/**
 * Workforce enforcement over stored lifecycle records: resident admission, resident credential grants, access
 * revocation with its restart reconciliation, and read access to the records.
 * @module @moonweaveai/cantilune-experimental-workforce
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-experimental-environment'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { WorkforceAdmission } from './admission.ts'
import { roleTemplateDomainSpec } from './assembly-progress.ts'
import { openCredentialGrants, type OpenedCredentialGrants } from './credential-access.ts'
import type { ResidentCredentialGrants } from './credential-grants.ts'
import { openChecked } from './domain-open.ts'
import { ProbationConfig, type ProbationConfigInput } from './probation-config.ts'
import { mountProbation, resolveProbation } from './probation-host.ts'
import type { ProbationSpawner } from './probation.ts'
import { WorkforceRecords } from './records.ts'
import { mountRetiredRequests } from './retired-requests.ts'
import { mountResidentRevocation } from './revocation-host.ts'
import type { ResidentRevocationService } from './revocation.ts'
import { workforceProbationMigration, workforceRecordDomainSpec } from './schema.ts'
import type { WorkforceService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './assembly-progress.ts'
export * from './credential-grants.ts'
export * from './revocation.ts'
export * from './probation.ts'
export * from './probation-config.ts'
export { pendingOffboardings } from './offboarding-pending.ts'
export { WorkforceAdmission, type WorkforceAdmissionUse } from './admission.ts'
export { installCredentialAccess, openCredentialGrants, type OpenedCredentialGrants } from './credential-access.ts'
export { WorkforceRecords } from './records.ts'
export { WORKFORCE_TRIGGER_PREFIX } from './retired-requests.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Read access to stored Workforce records. */
    workforce: WorkforceService
    /** Admission precondition for workforce reconciliation and stored lifecycle states. */
    workforceAdmission: WorkforceAdmission
    /** Credential grants for residents. Workforce publishes the ledger and enforces it on every credential access. */
    workforceCredentialGrants: ResidentCredentialGrants
    /** Access removal, present while duties, resident controls, the bus, the inbox, Space, and Session storage are. */
    residentRevocation: ResidentRevocationService
    /** Runs candidate evaluation work in a fresh ephemeral environment. Present only when `probation.enabled` is true. */
    workforceProbation: ProbationSpawner
  }
}

/** Cordis plugin name. */
export const name = 'workforce'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents']

/** Deployment configuration of `@moonweaveai/cantilune-experimental-workforce`. */
export interface Config {
  /** Probation spawner settings. */
  probation: ProbationConfig
  /** Resident credential access settings. */
  credentials: CredentialsConfig
}

/** Resident credential access settings. */
export interface CredentialsConfig {
  /**
   * Credential names residents read without a grant: provider API keys and infrastructure references. Every other
   * name, including one that no grant has ever named, is unreadable by residents until an active grant exists.
   */
  residentOpenNames: string[]
  /**
   * Allow active residents to resolve credentials declared by mounted `llm` provider routes (such as API keys
   * configured on the Models page and provider OAuth records) during host-side inference. Defaults to `true`.
   */
  allowConfiguredLlmProviders: boolean
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. Keys of removed settings are accepted. */
export interface ConfigInput {
  /** Probation spawner settings. */
  probation?: ProbationConfigInput
  /** Resident credential access settings. */
  credentials?: Partial<CredentialsConfig>
  [removedKey: string]: unknown
}

/** Loader config validator. Keys of removed settings are accepted and reported at startup. */
export const Config: z<ConfigInput, Config> = z.object({
  probation: ProbationConfig.default({}),
  credentials: z.object({
    residentOpenNames: z.array(z.string().min(1)).default([]),
    allowConfiguredLlmProviders: z.boolean().default(true),
  }).default({}),
})

/**
 * Start Workforce enforcement.
 * @param ctx - host context.
 * @param config - validated plugin config; keys other than `probation` and `credentials` are ignored with a warning.
 */
export async function apply(ctx: Context, config: ConfigInput = {}): Promise<void> {
  const ignored = Object.keys(config).filter(key => key !== 'probation' && key !== 'credentials')
  if (ignored.length > 0) {
    ctx.logger.warn(`workforce: config keys ${ignored.join(', ')} have no effect. Remove them from cordis.yml.`)
  }
  const probation = resolveProbation(ctx, config.probation)
  const records = await openChecked(ctx, workforceRecordDomainSpec, workforceProbationMigration)
  let progress: Domain<typeof roleTemplateDomainSpec>
  try {
    progress = await openChecked(ctx, roleTemplateDomainSpec)
  } catch (error) {
    await records.close()
    throw error
  }
  const workforce = new WorkforceRecords(records, progress, ctx.residents)
  const admission = new WorkforceAdmission(workforce)
  let grants: OpenedCredentialGrants
  try {
    grants = await openCredentialGrants(
      ctx,
      () => admission.reconciling(),
      new Set(config.credentials?.residentOpenNames ?? []),
      config.credentials?.allowConfiguredLlmProviders ?? true,
    )
  } catch (error) {
    await progress.close()
    await records.close()
    throw error
  }
  const dutiesAdmission = ctx.inject(['duties'], (scope) => {
    scope.effect(() => scope.duties.registerLifecycleAdmission(admission))
  })
  ctx.effect(function* () {
    yield async () => {
      await grants.domain.close()
      await progress.close()
      await records.close()
    }
    yield ctx.provide('workforce', workforce)
    yield ctx.provide('workforceAdmission', admission)
    yield ctx.provide('workforceCredentialGrants', grants.ledger)
    yield ctx.residents.registerAdmissionPrecondition(admission, 'workforce')
    yield () => { void dutiesAdmission.dispose() }
  }, 'workforce.service')
  await mountResidentRevocation(ctx)
  await mountRetiredRequests(ctx)
  mountProbation(ctx, probation, workforce)
}
