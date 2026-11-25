/** Persisted publication metadata. The bearer is never stored. */

import { z } from 'zod'

/** A published text revision indexed by the SHA-256 digest of its bearer. */
export const publicDocumentLinkRecord = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  revisionId: z.string().min(1),
  title: z.string().min(1).max(300),
  publishedAt: z.number().int().nonnegative(),
})

/** Fixed publication metadata for one document. */
export type PublicDocumentLinkRecord = z.infer<typeof publicDocumentLinkRecord>

/** Lowercase digest of a single publication bearer. */
export const publicDocumentLinkDigest = z.string().regex(/^[a-f0-9]{64}$/u)
