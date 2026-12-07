/** Private Host records of knowledge question evidence. */
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'

const id = z.string().min(1)
const source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), pageId: id, revisionId: id }),
  z.object({ kind: z.literal('session'), sessionId: id, seq: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('fact'), factId: id, sourceSessionId: id }),
])

/** Durable evidence contains identities, never query text or excerpts. */
export const knowledgeDomain = defineDomain({
  name: 'knowledge_threads',
  version: 1,
  layout: 'single',
  tables: {
    threads: domainTable(z.object({
      spaceId: id, principalId: id, residentId: id,
      createdAt: z.number().int().nonnegative(),
      sources: z.array(source),
    })),
  },
})
