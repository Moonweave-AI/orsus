/** Durable calendar blocks and checklist preferences scoped to a Space member. */
import { defineDomain, type Domain } from '@moonweaveai/dsh-storage-domain'
import { z } from 'zod'
import { blockOf } from './schedule.ts'
import { PlannerBlockId } from './types.ts'

/** Record validation and owner fields for the member calendar. */
export const plannerBlockDomain = defineDomain({
  name: 'planner_blocks',
  version: 1,
  tables: {
    home_checklists: { valueSchema: z.literal(true) },
    blocks: {
      valueSchema: z.object({
        id: z.uuid().transform(PlannerBlockId),
        spaceId: z.string().min(1),
        principalId: z.string().min(1),
        title: z.string().trim().min(1),
        kind: z.enum(['task', 'event', 'focus', 'proposal']),
        start: z.string(),
        end: z.string(),
        taskId: z.string().min(1).optional(),
        proposedBy: z.string().min(1).optional(),
        placement: z.literal(true).optional(),
        // Rows stored before revisions existed read as revision 1.
        revision: z.number().int().positive().default(1),
      }).refine(row => blockOf(row.start, row.end) !== undefined),
    },
  },
})

/** Open planner block storage. */
export type PlannerBlockDomain = Domain<typeof plannerBlockDomain>
