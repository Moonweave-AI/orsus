/** Branded identities that memory records and requests carry across package edges. */

import { brandString, type Branded } from '@moonweaveai/orsus-brand'

/** Identifies one remembered fact. A fact id is unique across residents and stays valid after the fact is invalidated. */
export type FactId = Branded<'FactId'>

/**
 * Brand a fact id issued by a memory provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as a fact identity.
 */
export function FactId(id: string): FactId {
  return brandString<FactId>(id)
}

/**
 * Identifies one resident, the owner of every memory record.
 * Declared here, not imported from the resident package, because that package depends on memory and an import back
 * would form a package cycle. The brand name `ResidentId` is the same, so values from either declaration are
 * interchangeable.
 */
export type ResidentId = Branded<'ResidentId'>

/**
 * Brand a resident id issued by the resident package.
 * @param id - resident identity.
 * @returns the same string branded as a resident identity.
 */
export function ResidentId(id: string): ResidentId {
  return brandString<ResidentId>(id)
}

/** Identity of one resident extraction and its durable memory receipt. */
export type ExtractionId = Branded<'ExtractionId'>

/**
 * Brand an extraction key derived from the resident and original Session range.
 * @param id - stable extraction key.
 * @returns the branded key.
 */
export function ExtractionId(id: string): ExtractionId {
  return brandString<ExtractionId>(id)
}

/** Identifies one stored episode summary. */
export type EpisodeId = Branded<'EpisodeId'>

/**
 * Brand an episode id issued by a memory provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as an episode identity.
 */
export function EpisodeId(id: string): EpisodeId {
  return brandString<EpisodeId>(id)
}

/** Identifies one remembered procedure, the link from a resident to a learned skill. */
export type ProcedureId = Branded<'ProcedureId'>

/**
 * Brand a procedure id issued by a memory provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as a procedure identity.
 */
export function ProcedureId(id: string): ProcedureId {
  return brandString<ProcedureId>(id)
}

/** Identifies one snapshot of a resident's notes file. */
export type NotesSnapshotId = Branded<'NotesSnapshotId'>

/**
 * Brand a notes snapshot id issued by a memory provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as a notes snapshot identity.
 */
export function NotesSnapshotId(id: string): NotesSnapshotId {
  return brandString<NotesSnapshotId>(id)
}

/** Identifies one bi-temporal entity-relation edge in the memory knowledge graph. */
export type MemoryEdgeId = Branded<'MemoryEdgeId'>

/**
 * Brand a memory edge id issued by a memory provider.
 * @param id - provider-issued edge identity.
 * @returns the same string branded as a memory edge identity.
 */
export function MemoryEdgeId(id: string): MemoryEdgeId {
  return brandString<MemoryEdgeId>(id)
}

/** Identifies one persisted sleep-time consolidation run record. */
export type ConsolidationRunId = Branded<'ConsolidationRunId'>

/**
 * Brand a consolidation run id issued by a memory provider.
 * @param id - provider-issued consolidation run identity.
 * @returns the same string branded as a consolidation run identity.
 */
export function ConsolidationRunId(id: string): ConsolidationRunId {
  return brandString<ConsolidationRunId>(id)
}
