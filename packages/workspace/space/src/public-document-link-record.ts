/** Persisted publication metadata. The bearer is never stored. */

import { z } from 'zod'

/** A published text revision indexed by the SHA-256 digest of its bearer. */
export const publicDocumentLinkRecord = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  revisionId: z.string().min(1),
  title: z.string().min(1).max(300),
  publishedAt: z.number().int().nonnegative(),
  /** Epoch milliseconds after which the bearer opens nothing; absent for a link that stays until it is revoked. */
  expiresAt: z.number().int().nonnegative().optional(),
  /** Whether a visitor of this link may read and leave public comments; a stored link without the field allows neither. */
  comments: z.boolean().default(false),
})

/** Fixed publication metadata for one document. */
export type PublicDocumentLinkRecord = z.infer<typeof publicDocumentLinkRecord>

/** Lowercase digest of a single publication bearer. */
export const publicDocumentLinkDigest = z.string().regex(/^[a-f0-9]{64}$/u)

/**
 * One comment a visitor without an account left on a published page. Every field is untrusted text from the internet;
 * it is never parsed as markup, a link, or a mention.
 */
export const publicCommentRecord = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  /** Display name the visitor typed; absent when they left none. */
  name: z.string().min(1).max(200).optional(),
  text: z.string().min(1).max(20_000),
  /** Epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
})

/** Stored value of {@link publicCommentRecord}. */
export type PublicCommentRecord = z.infer<typeof publicCommentRecord>
