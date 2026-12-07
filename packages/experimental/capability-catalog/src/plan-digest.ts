/**
 * Binds an approval audit reason to the reviewed install plan.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/plan-digest
 */

import { createHash } from 'node:crypto'
import type { InstallPlan } from './install-types.ts'

const DIGEST_PREFIX = 'Install plan SHA-256: '

/**
 * Hash the review facts and the resolved install target in a fixed field order.
 * The agent id is left out: the approval ledger already binds the decision to the requesting Session,
 * and install recomputes the plan for the calling Agent.
 * @param plan - the install plan.
 * @returns the hexadecimal SHA-256 digest.
 */
export function planDigest(plan: InstallPlan): string {
  const { entry } = plan
  return createHash('sha256').update(JSON.stringify([
    entry.id, entry.kind, entry.name, entry.version, entry.publisher, entry.publisherEvidence, entry.digest,
    entry.installTarget?.spec, entry.installTarget?.registry,
    plan.scope, plan.preset, plan.environmentId, plan.reason,
    entry.permissions, entry.network, entry.credentials, entry.costNotes, plan.changes,
  ])).digest('hex')
}

/**
 * Carry the plan digest in the reason that survives Inbox suspension and Session audit.
 * @param reason - the rendered install diff.
 * @param plan - the plan rendered in the diff.
 * @returns the reason with its final digest line.
 */
export function bindPlanReason(reason: string, plan: InstallPlan): string {
  return `${reason}\n${DIGEST_PREFIX}${planDigest(plan)}`
}

/**
 * Read the digest from the last line of the audited approval reason.
 * @param reason - the reason logged by the approval service.
 * @returns the plan digest, or undefined if no digest was recorded.
 */
export function approvedPlanDigest(reason: string | undefined): string | undefined {
  const line = reason?.slice(reason.lastIndexOf('\n') + 1)
  if (line === undefined || !line.startsWith(DIGEST_PREFIX)) return undefined
  const digest = line.slice(DIGEST_PREFIX.length)
  return /^[a-f0-9]{64}$/.test(digest) ? digest : undefined
}
