/**
 * Durable record of a member asking for access to a page they cannot read.
 * @module @moonweaveai/cantilune-space/src/access-requests
 */

import { z } from 'zod'

const id = z.string().min(1)

/** Access a requester asks for; `read` admits comments no more than the grant actions say. */
export const accessRequestLevel = z.enum(['read', 'comment', 'write'])

/**
 * One request for page access. It names the page by id only; the page title is read for deciders at list time so the
 * request never carries it to the requester's notices.
 */
export const accessRequestRecord = z.object({
  spaceId: id,
  pageId: id,
  requesterId: id,
  level: accessRequestLevel,
  note: z.string().max(500).default(''),
  state: z.enum(['open', 'approved', 'denied', 'withdrawn']),
  /** Human who approved or denied; null while the request is open or after the requester withdrew it. */
  decidedBy: id.nullable().default(null),
  /** Access granted by approval, which can be lower than the requested level. */
  grantedLevel: accessRequestLevel.nullable().default(null),
  decidedAt: z.string().nullable().default(null),
  createdAt: z.string(),
})

/** Validated value of {@link accessRequestRecord}. */
export type AccessRequestRecord = z.infer<typeof accessRequestRecord>

/** Page grant actions that realize each requested access level. */
export const ACCESS_LEVEL_ACTIONS = {
  read: ['read'],
  comment: ['read', 'comment'],
  write: ['read', 'comment', 'write'],
} as const satisfies Record<AccessRequestRecord['level'], readonly ('read' | 'comment' | 'write')[]>
