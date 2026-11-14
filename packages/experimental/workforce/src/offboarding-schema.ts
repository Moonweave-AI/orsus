/** Durable baseline and ownership inventory for restart-safe offboarding. */
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { SessionId } from '@moonweaveai/dsh-session'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { z } from 'zod'
import type { MemberRef } from './types.ts'
import type { OffboardingGenerationSnapshot, OffboardingSessionDirectory } from './offboarding-integrity.ts'
import type { OffboardingWork, OffboardingWorkId, OffboardingWorkRevision } from './offboarding.ts'

/** Immutable baseline and handoff inventory; retained after archive and never recaptured on retry. */
export interface OffboardingJournal {
  readonly sessions: readonly OffboardingSessionDirectory[]
  readonly before: OffboardingGenerationSnapshot
  readonly successor: MemberRef
  readonly work: readonly OffboardingWork[]
}

const member: z.ZodType<MemberRef> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.strictObject({ kind: z.literal('agent'), resident: z.string().min(1).transform(ResidentId) }),
])
const journal: z.ZodType<OffboardingJournal> = z.strictObject({
  sessions: z.array(z.strictObject({ sessionId: z.string().min(1).transform(SessionId), directory: z.string().min(1) })),
  before: z.record(z.string().transform(SessionId), z.record(z.string().min(1), z.string().regex(/^[a-f0-9]{64}$/))),
  successor: member,
  work: z.array(z.strictObject({
    id: z.string().min(1).transform(value => value as OffboardingWorkId),
    revision: z.string().min(1).transform(value => value as OffboardingWorkRevision),
    kind: z.enum(['task', 'commitment', 'seat']),
  })),
})

/** Offboarding baseline and original CAS tokens, keyed by resident and approved request; no Session bytes are stored here. */
export const offboardingDomainSpec = defineDomain({
  name: 'workforce_offboarding', version: 1, layout: 'single',
  tables: { journals: domainTable<string, OffboardingJournal>(journal) },
})
