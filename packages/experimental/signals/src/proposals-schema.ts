/**
 * Stored-record schema and the `replan_proposal` domain.
 * @module @moonweaveai/dsh-experimental-signals/proposals-schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  CircleId, KeyResultId, ProposalId, REPLAN_OPS, REPLAN_ROUTE_REASONS, REPLAN_STATES, REPLAN_TARGET_KINDS,
} from './proposals-types.ts'
import type { ProposalInboxItemId, ReplanProposal } from './proposals-types.ts'
import { SignalId, StoryId } from './types.ts'

const epochMs = z.number().int().nonnegative()
const text = z.string().min(1).max(10_000)
const member = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: z.string().min(1).transform(value => ResidentId(value)) }),
])

/** Schema of a stored {@link ReplanProposal}. Optional fields that are undefined are omitted from the parsed row. */
export const proposalSchema: z.ZodType<ReplanProposal> = z.object({
  id: z.string().min(1).transform(value => ProposalId(value)),
  storyId: z.string().min(1).transform(value => StoryId(value)).optional(),
  author: z.string().min(1).transform(value => ResidentId(value)),
  circleId: z.string().min(1).transform(value => CircleId(value)),
  impact: z.object({
    keyResults: z.array(z.string().min(1).transform(value => KeyResultId(value))).max(1_000),
    projects: z.array(z.string().min(1)).min(1).max(1_000),
    scheduleDeltaDays: z.number(),
  }),
  changes: z.array(z.object({
    op: z.enum(REPLAN_OPS),
    target: z.object({ kind: z.enum(REPLAN_TARGET_KINDS), id: z.string().min(1) }),
    patch: z.record(z.string(), z.json()),
  })).min(1).max(1_000),
  evidence: z.object({
    signals: z.array(z.string().min(1).transform(value => SignalId(value))).max(1_000),
    summary: text,
  }),
  state: z.enum(REPLAN_STATES),
  route: z.enum(['coordinator', 'owner']),
  routeReason: z.enum(REPLAN_ROUTE_REASONS),
  createdAt: epochMs,
  expiresAt: epochMs,
  latencyMs: epochMs,
  inboxItemId: z.string().min(1).transform(value => value as ProposalInboxItemId).optional(),
  decidedBy: member.optional(),
  decidedAt: epochMs.optional(),
  receipt: z.object({ revisions: z.array(z.string().min(1)).max(10_000) }).optional(),
  failure: text.optional(),
}).transform((row) => {
  const { storyId, inboxItemId, decidedBy, decidedAt, receipt, failure, ...required } = row
  return {
    ...required,
    ...(storyId === undefined ? {} : { storyId }),
    ...(inboxItemId === undefined ? {} : { inboxItemId }),
    ...(decidedBy === undefined ? {} : { decidedBy }),
    ...(decidedAt === undefined ? {} : { decidedAt }),
    ...(receipt === undefined ? {} : { receipt }),
    ...(failure === undefined ? {} : { failure }),
  }
}).refine(row => row.createdAt <= row.expiresAt, { message: 'createdAt must not exceed expiresAt' })

/** Proposal domain. Its only table is `records`, keyed by proposal id. */
export const proposalDomainSpec = defineDomain({
  name: 'replan_proposal',
  version: 1,
  tables: {
    records: domainTable<ProposalId, ReplanProposal>(proposalSchema),
  },
})
