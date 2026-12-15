/** Match complete trajectory preconditions using the writer's Unicode case and whitespace rules. */

import type { PoolClient } from 'pg'
import { sha256Hex } from './hashing.ts'

/**
 * Normalize an exact precondition independently of the database locale.
 * @param text - Authored precondition.
 * @returns Exact case-insensitive lookup key.
 */
export function trajectoryPrecondition(text: string): string {
  return text.trim().toLowerCase()
}

interface PreconditionPosting {
  readonly precondition: string
  readonly digest: string
  readonly occurrences: number
  readonly ordinal: number
}

/**
 * Count normalized terms for a trajectory without losing repeated preconditions.
 * @param preconditions - Authoritative precondition list.
 * @returns The complete distinct normalized postings.
 */
export function trajectoryPreconditionPostings(preconditions: readonly string[]): readonly PreconditionPosting[] {
  const counts = new Map<string, number>()
  for (const item of preconditions) {
    const term = trajectoryPrecondition(item)
    if (term.length > 0) counts.set(term, (counts.get(term) ?? 0) + 1)
  }
  return Array.from(counts, ([precondition, occurrences], ordinal) => ({
    precondition, digest: sha256Hex(precondition), occurrences, ordinal,
  }))
}

interface TrajectoryPreconditions {
  readonly tenant_id: string
  readonly namespace: string
  readonly trajectory_id: string
  readonly postings: readonly PreconditionPosting[]
}

/**
 * Insert normalized exact terms alongside their authoritative trajectories.
 * @param client - Connection inside the trajectory write or migration transaction.
 * @param trajectories - Existing or just-inserted trajectory preconditions.
 */
export async function indexTrajectoryPreconditions(client: PoolClient, trajectories: readonly TrajectoryPreconditions[]): Promise<void> {
  const postings = trajectories.flatMap(({ postings, ...owner }) => postings.map(posting => ({ ...owner, ...posting })))
  if (postings.length === 0) return
  await client.query(
    `INSERT INTO memory.trajectory_preconditions
       (tenant_id, namespace, trajectory_id, digest, ordinal, precondition, occurrences)
     SELECT tenant_id, namespace, trajectory_id, digest, ordinal, precondition, occurrences
     FROM jsonb_to_recordset($1::jsonb) AS p(
       tenant_id text, namespace text, trajectory_id text, digest text, ordinal integer, precondition text, occurrences integer
     )`,
    [JSON.stringify(postings)],
  )
}
