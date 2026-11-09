/**
 * Resident agents: durable identities with revisioned charters, served as
 * `ctx.residents` over the `resident` storage domain.
 * @module @moonweaveai/dsh-experimental-resident
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/dsh-storage-domain'
import { ResidentStoreInvalid } from './errors.ts'
import { findStoreIssues } from './integrity.ts'
import { ResidentRegistry } from './registry.ts'
import { residentDomainSpec } from './schema.ts'
import type {} from './service.ts'

export * from './charter-errors.ts'
export type { CharterResolver } from './charter-resolvers.ts'
export type { ApprovalVerdict, CharterIssue, CharterIssueKind, ProtectedField, RejectedApprovalVerdict } from './charter-types.ts'
export { AUTONOMY_CAPS, PROTECTED_FIELDS } from './charter-types.ts'
export * from './errors.ts'
export type * from './service.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'resident'

/** Services the registry needs before it starts. */
export const inject = ['storageDomain']

/** Deployment limits of the resident registry. */
export interface Config {
  /** Most non-archived residents a deployment can hold; provisioning beyond it fails. */
  maxResidents: number
  /** Minutes a work thread may stay idle before it closes. */
  threadIdleCloseMinutes: number
}

/** Limits as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  maxResidents: z.number().step(1).min(1).default(24),
  threadIdleCloseMinutes: z.number().step(1).min(1).default(120),
})

/**
 * Open the `resident` domain, verify its records, and provide `ctx.residents`.
 * @param ctx - host context with the domain data form.
 * @param config - validated limits.
 * @returns after the service is provided.
 * @throws ResidentStoreInvalid when stored records reference records that are not stored; nothing is provided and nothing is written.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(residentDomainSpec)
  ctx.effect(() => () => domain.close(), 'resident.domainClose')
  const issues = findStoreIssues(domain)
  if (issues.length > 0) throw new ResidentStoreInvalid(issues)
  const registry = new ResidentRegistry(domain, config.maxResidents, ctx.logger)
  ctx.effect(() => () => { registry.dispose() }, 'resident.listeners')
  ctx.provide('residents', registry)
}
