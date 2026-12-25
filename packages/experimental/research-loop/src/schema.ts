/**
 * Durable Zod schemas and `campaign` storage domain specification (`campaigns`, `campaign_nodes`, `campaign_edges`)
 * with monotonic {@link CAMPAIGN_SCHEMA_VERSION}.
 * @module @moonweaveai/orsus-experimental-research-loop/schema
 */

import { ClaimId, EvidenceActorId, RunId } from '@moonweaveai/orsus-experimental-evidence'
import { InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { ResidentId, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import { JobId } from '@moonweaveai/orsus-jobs'
import { SessionId } from '@moonweaveai/orsus-session'
import { defineDomain, domainTable, jsonValueSchema, type Domain, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import {
  BRANCH_ENV_MODES,
  CAMPAIGN_EDGE_KINDS,
  CAMPAIGN_NODE_KINDS,
  CAMPAIGN_NODE_STATUSES,
  CAMPAIGN_STATUSES,
  CHECKPOINT_DECISIONS,
  CHECKPOINT_STATUSES,
  CampaignEdgeId,
  CampaignId,
  CampaignNodeId,
  CheckpointId,
  EXPERIMENT_ROLES,
  PathFingerprint,
} from './ids.ts'
import type {
  CampaignBudget,
  CampaignEdgeRecord,
  CampaignNodeRecord,
  CampaignRecord,
  CampaignSpaceMirrorRefs,
  CheckpointRecord,
  ExperimentBranchEnvRecord,
} from './types.ts'

/** Monotonic schema version of the `campaign` storage domain. */
export const CAMPAIGN_SCHEMA_VERSION = 1

const epochMs = z.number().int().nonnegative()
const nonEmptyString = z.string().min(1)
const isoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'must be YYYY-MM-DD')

const metadataSchema: z.ZodType<Readonly<Record<string, JsonValue>>> = z.record(z.string(), jsonValueSchema)

const evidenceActorSchema = z.object({
  kind: z.enum(['human', 'resident', 'session', 'system']),
  id: nonEmptyString.transform(value => EvidenceActorId(value)),
})

const memberRefSchema: z.ZodType<MemberRef> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('human'),
    principal: nonEmptyString,
  }),
  z.object({
    kind: z.literal('agent'),
    resident: nonEmptyString.transform(value => ResidentId(value)),
  }),
])

const budgetSchema: z.ZodType<CampaignBudget> = z.object({
  maxExperiments: z.number().int().positive().optional(),
  maxDurationMs: z.number().int().positive().optional(),
  maxCost: z.number().nonnegative().optional(),
})

const spaceMirrorSchema: z.ZodType<CampaignSpaceMirrorRefs> = z.object({
  spaceId: nonEmptyString,
  projectId: nonEmptyString,
  worldModelDocId: nonEmptyString,
  nodesDbDocId: nonEmptyString,
  edgesDbDocId: nonEmptyString,
  actor: z.object({ kind: z.enum(['human', 'agent']), id: nonEmptyString }).optional(),
  failures: z.array(z.object({
    part: z.enum(['space', 'project', 'worldModel', 'nodes', 'edges']),
    status: z.enum(['pending', 'refused', 'invalid', 'forbidden', 'in-use', 'removed', 'unavailable', 'error']),
    reason: z.string(),
    operation: z.string().optional(),
  })).optional(),
})

const branchEnvSchema: z.ZodType<ExperimentBranchEnvRecord> = z.object({
  mode: z.enum(BRANCH_ENV_MODES),
  ref: nonEmptyString,
  cwd: nonEmptyString.optional(),
  jobId: nonEmptyString.transform(value => JobId(value)).optional(),
})

/** Durable schema for one {@link CheckpointRecord}. */
export const checkpointRecordSchema: z.ZodType<CheckpointRecord> = z.object({
  id: nonEmptyString.transform(value => CheckpointId(value)),
  campaignId: nonEmptyString.transform(value => CampaignId(value)),
  nodeId: nonEmptyString.transform(value => CampaignNodeId(value)),
  title: nonEmptyString,
  summary: z.string(),
  status: z.enum(CHECKPOINT_STATUSES),
  recipients: z.array(nonEmptyString),
  inboxItemId: nonEmptyString.transform(value => InboxItemId(value)).optional(),
  continuationToken: nonEmptyString,
  decision: z.enum(CHECKPOINT_DECISIONS).optional(),
  decidedBy: memberRefSchema.optional(),
  decisionNote: z.string().optional(),
  createdAt: epochMs,
  consumedAt: epochMs.optional(),
  resumedCount: z.number().int().min(0).max(1),
})

/** Durable schema for one row in `campaigns`. */
export const campaignRecordSchema: z.ZodType<CampaignRecord> = z.object({
  id: nonEmptyString.transform(value => CampaignId(value)),
  title: nonEmptyString,
  question: nonEmptyString,
  status: z.enum(CAMPAIGN_STATUSES),
  activeFrameNodeId: nonEmptyString.transform(value => CampaignNodeId(value)),
  asOf: isoDaySchema.optional(),
  criteria: z.array(nonEmptyString).optional(),
  budget: budgetSchema.optional(),
  spaceMirror: spaceMirrorSchema.optional(),
  createdBy: evidenceActorSchema,
  session: nonEmptyString.transform(value => SessionId(value)),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Durable schema for one row in `campaign_nodes`. */
export const campaignNodeRecordSchema: z.ZodType<CampaignNodeRecord> = z.object({
  id: nonEmptyString.transform(value => CampaignNodeId(value)),
  campaignId: nonEmptyString.transform(value => CampaignId(value)),
  kind: z.enum(CAMPAIGN_NODE_KINDS),
  status: z.enum(CAMPAIGN_NODE_STATUSES),
  title: nonEmptyString,
  summary: z.string(),
  pathKey: nonEmptyString.transform(value => PathFingerprint(value)),
  experimentRole: z.enum(EXPERIMENT_ROLES).optional(),
  score: z.number().optional(),
  failureReason: nonEmptyString.optional(),
  branchEnv: branchEnvSchema.optional(),
  runId: nonEmptyString.transform(value => RunId(value)).optional(),
  claimIds: z.array(nonEmptyString.transform(value => ClaimId(value))),
  checkpoint: checkpointRecordSchema.optional(),
  asOf: isoDaySchema.optional(),
  metadata: metadataSchema.optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Durable schema for one row in `campaign_edges`. */
export const campaignEdgeRecordSchema: z.ZodType<CampaignEdgeRecord> = z.object({
  id: nonEmptyString.transform(value => CampaignEdgeId(value)),
  campaignId: nonEmptyString.transform(value => CampaignId(value)),
  fromNodeId: nonEmptyString.transform(value => CampaignNodeId(value)),
  toNodeId: nonEmptyString.transform(value => CampaignNodeId(value)),
  kind: z.enum(CAMPAIGN_EDGE_KINDS),
  reason: nonEmptyString.optional(),
  excludedPathKey: nonEmptyString.transform(value => PathFingerprint(value)).optional(),
  createdAt: epochMs,
})

/** Storage domain specification for `campaign`. Version {@link CAMPAIGN_SCHEMA_VERSION}. */
export const campaignDomainSpec = defineDomain({
  name: 'campaign',
  version: CAMPAIGN_SCHEMA_VERSION,
  tables: {
    campaigns: domainTable<CampaignId, CampaignRecord>(campaignRecordSchema),
    campaign_nodes: domainTable<CampaignNodeId, CampaignNodeRecord>(campaignNodeRecordSchema),
    campaign_edges: domainTable<CampaignEdgeId, CampaignEdgeRecord>(campaignEdgeRecordSchema),
  },
})

/** Opened typed handle of the `campaign` storage domain. */
export type CampaignDomain = Domain<typeof campaignDomainSpec>

/**
 * Open the `campaign` storage domain on the mounted `ctx.storageDomain` facility.
 * @param facility - mounted storage domain facility.
 * @returns the opened typed domain handle.
 */
export function openCampaignDomain(facility: DomainFacility): Promise<CampaignDomain> {
  return facility.open(campaignDomainSpec)
}
