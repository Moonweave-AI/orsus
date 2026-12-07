/** Schemas and physical storage for authoritative resident commitments. */

import { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { COMMITMENT_STATES, CommitmentId, type CommitmentRecord } from './commitments-types.ts'
import { ResidentId } from './types.ts'

const residentId = z.string().min(1).transform(ResidentId)
const commitmentId = z.string().min(1).transform(CommitmentId)
const member = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.strictObject({ kind: z.literal('agent'), resident: residentId }),
])

/** Durable fields of an authoritative commitment. */
export const commitmentRecordSchema: z.ZodType<CommitmentRecord> = z.strictObject({
  id: commitmentId,
  residentId,
  to: member,
  owner: member.optional(),
  what: z.string().trim().min(1),
  due: z.number().int().nonnegative(),
  state: z.enum(COMMITMENT_STATES),
  sourceSession: z.string().min(1).transform(SessionId),
  sourceSeq: z.number().int().nonnegative().transform(SessionSeq),
})

/** Commitment rows and the exact candidate keys consumed by promotions. */
export const commitmentDomainSpec = defineDomain({
  name: 'commitment',
  version: 1,
  tables: {
    commitments: domainTable<CommitmentId, CommitmentRecord>(commitmentRecordSchema),
    handoff_receipts: domainTable<string, { expected: CommitmentRecord; owner: import('./types.ts').MemberRef }>(
      z.strictObject({ expected: commitmentRecordSchema, owner: member })),
    promotions: domainTable<string, CommitmentId>(commitmentId),
  },
})
