/**
 * Validation schema of stored allowances.
 * @module @moonweaveai/orsus-experimental-autonomy/allowance-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/orsus-session'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ALLOWANCE_SCOPES, AllowanceId, type AllowanceMatcher, type AllowanceRecord } from './allowance-types.ts'

const epochMs = z.number().int().nonnegative()

/** Validation schema of an {@link AllowanceMatcher}. */
export const allowanceMatcherSchema: z.ZodType<AllowanceMatcher> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('any') }).strict(),
  z.object({ kind: z.literal('arguments'), sha256: z.string().regex(/^[0-9a-f]{64}$/u) }).strict(),
  z.object({ kind: z.literal('operation'), field: z.string().min(1), value: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('similar'), keys: z.array(z.string().min(1)).min(1) }).strict(),
])

/** Validation schema of a stored allowance. */
export const allowanceSchema: z.ZodType<AllowanceRecord> = z.object({
  id: z.string().min(1).transform(value => AllowanceId(value)),
  scope: z.enum(ALLOWANCE_SCOPES),
  residentId: z.string().min(1).transform(value => ResidentId(value)),
  sessionId: z.string().min(1).transform(value => SessionId(value)).optional(),
  toolName: z.string().min(1),
  matcher: allowanceMatcherSchema,
  createdAt: epochMs,
  expiresAt: epochMs,
  usesLeft: z.number().int().nonnegative().optional(),
  grantedBy: z.string().min(1).optional(),
  approvalRef: z.string().min(1),
  uses: z.number().int().nonnegative(),
  lastUsedAt: epochMs.optional(),
  revokedAt: epochMs.optional(),
  revokedBy: z.string().min(1).optional(),
  expiredAt: epochMs.optional(),
}).strict()
