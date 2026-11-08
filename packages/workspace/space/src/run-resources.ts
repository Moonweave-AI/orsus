/** Durable execution bindings and candidate artifact references for native attempts. @module dsh-space/run-resources */

import { z } from 'zod'
import { projectResourceRef } from './workstreams.ts'
import type { RunRecord } from './spec.ts'
import type { TaskEvidenceCandidateId } from './task-candidate.ts'
const id = z.string().min(1)

/** A selected project or resource; null mount/workspace selects no additional filesystem workspace. */
export const runExecutionResource = z.object({ bindingId: id, projectId: id, mountId: id.nullable(), workspaceId: id.nullable(),
  /** Absent in legacy attempts; null selects the associated logical project itself. */
  resourceRef: projectResourceRef.pick({ type: true, objectId: true, version: true }).nullable().optional(),
})

/** Unverified source label for an existing pinned content revision. */
export const artifactSourceRef = z.object({ provider: z.enum(['cantilune', 'filesystem', 'git', 'external']), locator: id })

/** Candidate evidence retained separately from independent task acceptance. */
export const runArtifactRecord = z.object({
  kind: z.enum(['page', 'file', 'experiment', 'changeset']), pageId: id, revisionId: id, version: id,
  evidence: z.string().nullable(),
  evidenceHistory: z.array(z.object({ evidence: z.string().nullable(), submittedAt: z.string(), submittedBy: id })).default([]),
  sourceRef: artifactSourceRef.nullable(), digest: z.string().nullable(),
  mediaType: z.string(), fileName: z.string().nullable(), mountId: id.nullable(), externalUri: z.string().nullable(),
  status: z.literal('candidate'), submittedAt: z.string(), submittedBy: id,
})

/** Selected existing execution resource for one native attempt. */
export type RunExecutionResource = z.infer<typeof runExecutionResource>
/** Durable candidate artifact facts; presence does not establish verification or acceptance. */
export type RunArtifactRecord = z.infer<typeof runArtifactRecord>

/**
 * Select the last registered candidate for each page without changing retained artifact history.
 * @param artifacts - Candidate versions in their retained registration order.
 * @returns One candidate per page, ordered by the page's first registration.
 */
export function currentRunArtifacts(artifacts: readonly RunArtifactRecord[]): RunArtifactRecord[] {
  return [...new Map(artifacts.map(artifact => [artifact.pageId, artifact])).values()]
}

/**
 * Identify a bound project page used as execution context rather than explicitly selected source evidence.
 * Legacy unclassified pins follow their execution project's context role; anchored and multiple revisions remain sources.
 * @param run - execution resource and retained input roles.
 * @param pageId - input page to classify.
 * @returns whether project-body progress updates may leave this input's acceptance current.
 */
export function isRunProjectContextPage(run: Pick<RunRecord, 'executionResource' | 'inputPins'>, pageId: string): boolean {
  const resource = run.executionResource
  if (resource?.projectId !== pageId || resource.resourceRef?.type === 'page' && resource.resourceRef.objectId === pageId) return false
  const pins = run.inputPins.filter(pin => pin.pageId === pageId)
  return pins.length === 1 && pins[0]?.anchor === null && pins[0].role !== 'source'
}

/** Submit one existing immutable content revision as a candidate artifact. */
export interface RunArtifactInput {
  readonly kind: RunArtifactRecord['kind']
  readonly pageId: string
  readonly revisionId: string
  readonly version: string
  readonly evidence: string | null
  readonly sourceRef?: RunArtifactRecord['sourceRef']
}

/** Trusted current-state checks for one serialized native attempt mutation. */
export interface RunWritePreconditions {
  /** Exact immutable evidence selected before independent review. */
  readonly candidateId?: TaskEvidenceCandidateId
  readonly expectedRevision?: number
  readonly authorize?: () => void
  /** Independent review's current readable input baseline, covering every retained execution input page. */
  readonly reviewInputPins?: readonly { readonly pageId: string; readonly revisionId: string }[]
}

/** Revalidate retained execution without changing its original artifacts or completion time. */
export interface RunRevalidationPreconditions extends RunWritePreconditions {
  /** Exact current candidate versions independently inspected by the reviewer. */
  readonly artifacts: readonly RunArtifactRecord[]
  /** Previously selected decision, null only when repairing a legacy missing association. */
  readonly expectedAcceptanceDecisionId: string | null
}
