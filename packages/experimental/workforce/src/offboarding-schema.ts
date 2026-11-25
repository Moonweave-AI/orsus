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

const completedStages = ['freeze', 'handoff', 'knowledge-draft', 'revocation', 'budget-close', 'archive'] as const

/** An offboarding outcome whose completed effects were verified by the orchestrator. */
export type OffboardingCompletedStage = (typeof completedStages)[number]

/** Latest committed execution progress for one approved offboarding. */
export interface OffboardingProgress {
  readonly startedAt: number
  readonly updatedAt: number
  readonly completed: readonly OffboardingCompletedStage[]
  readonly failedAt?: string | undefined
  readonly work?: {
    readonly tasks: number
    readonly commitments: number
    readonly seats: number
  } | undefined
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

const progressSchema = z.strictObject({
  startedAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  completed: z.array(z.enum(completedStages)),
  failedAt: z.string().min(1).optional(),
})

/** Offboarding baseline and verified progress keyed by resident and approved request. */
export const offboardingDomainSpec = defineDomain({
  name: 'workforce_offboarding', version: 1, layout: 'single',
  tables: { journals: domainTable<string, OffboardingJournal>(journal), progress: domainTable(progressSchema) },
})
