/** Read the durable work and maintenance evidence for one extracted commitment candidate. */

import type { MemoryExtractionEvidence } from '@moonweaveai/orsus-experimental-memory'
import type { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import { SessionPersistenceNotFoundError, type SessionPersistence } from '@moonweaveai/orsus-session-persistence'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { CommitmentCandidateRef } from './commitments-types.ts'
import { episodeTrust, formatExtractionPrompt, parseExtractionOutput, settledExtractionOutput } from './episodes.ts'
import type { residentDomainSpec } from './schema.ts'
import type { ResidentId } from './types.ts'

/** One candidate and the original work event selected to support it. */
export interface CommitmentEvidenceRequest {
  readonly residentId: ResidentId
  readonly candidate: CommitmentCandidateRef
  readonly sourceSeq: SessionSeq
}

/** Candidate content and evidence after verifying the completed extraction. */
export interface VerifiedCommitmentEvidence {
  readonly what: string
  /** Candidate deadline in epoch milliseconds. */
  readonly due: number
  readonly sourceSession: SessionId
  readonly sourceSeq: SessionSeq
}

/**
 * Verify the exact completed extraction, selected candidate, and original work evidence.
 * @param domain - resident jobs and exact thread ownership.
 * @param persistence - read access to the original work and maintenance Session logs.
 * @param memory - read-only verification of the committed extraction input.
 * @param request - addressed resident, candidate ordinal and chosen work event.
 * @param signal - optional cancellation of storage reads.
 * @returns verified candidate evidence, or undefined when missing, foreign, undated, incomplete, or ineligible.
 * @throws on cancellation or storage failure other than a missing Session.
 */
export async function verifyCommitmentEvidence(
  domain: Pick<Domain<typeof residentDomainSpec>, 'table'>,
  persistence: SessionPersistence,
  memory: MemoryExtractionEvidence,
  request: CommitmentEvidenceRequest,
  signal?: AbortSignal,
): Promise<VerifiedCommitmentEvidence | undefined> {
  signal?.throwIfAborted()
  const { residentId, candidate, sourceSeq } = request
  const job = domain.table('episode_extraction_jobs').get(candidate.extraction)
  if (job?.state !== 'complete' || job.id !== candidate.extraction || job.resident !== residentId
    || sourceSeq < job.from || sourceSeq > job.to) return undefined

  const threads = domain.table('resident_thread')
  const work = threads.get(job.session)
  const maintenance = threads.get(job.maintenance)
  if (work?.kind !== 'work' || work.residentId !== residentId
    || maintenance?.kind !== 'maintenance' || maintenance.residentId !== residentId) return undefined

  const options = signal === undefined ? undefined : { signal }
  try {
    await using source = await persistence.open(job.session, 'read', options)
    if (sourceSeq < source.inheritedEventCount || (job.sourceEvidence === true && job.from < source.inheritedEventCount)) return undefined
    const { events: prefix } = await source.read(0, job.to + 1, options)
    const events = prefix.slice(job.from)
    const end = events.at(-1)
    if (prefix[0]?.seq !== 0 || events[0]?.seq !== job.from || end?.seq !== job.to
      || end.type !== 'turn/end' || end.data.reason.kind !== 'completed') return undefined
    const prompt = formatExtractionPrompt(events, job)
    if (prompt.from !== job.from || !prompt.completeText.get(sourceSeq)?.trim()) return undefined

    await using log = await persistence.open(job.maintenance, 'read', options)
    if (log.inheritedEventCount !== 0) return undefined
    const output = settledExtractionOutput((await log.read(undefined, undefined, options)).events, job.message, prompt.text)
    if (output?.event !== job.result) return undefined
    const extraction = parseExtractionOutput(job, output.text, episodeTrust(prefix, job.from), prompt.sources)
    const item = extraction?.episode.commitments[candidate.ordinal]
    if (extraction === undefined || item?.due === undefined) return undefined
    if (!await memory.verifyCommittedExtraction(extraction)) return undefined
    signal?.throwIfAborted()
    return { what: item.what, due: item.due.getTime(), sourceSession: job.session, sourceSeq }
  } catch (error: unknown) {
    if (error instanceof SessionPersistenceNotFoundError) return undefined
    throw error
  }
}
