/** Compare-and-set task ownership and independent-acceptance authors over Space records. */
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import { ProjectGraphError } from './errors.ts'
import type { ProjectGraphAccess } from './types.ts'

/**
 * Agreement revision currently stored for a task page.
 * @param registry - Current Space authority.
 * @param access - Trusted actor and space.
 * @param taskPageId - Task page identity.
 * @returns the stored agreement revision, or 1 when none exists yet.
 * @throws ProjectGraphError NOT_FOUND when the page is not a readable task in this space.
 */
export function taskAgreementRevision(registry: SpaceRegistry, access: ProjectGraphAccess, taskPageId: string): number {
  const page = registry.getPage(taskPageId)
  if (!page || page.kind !== 'task' || page.spaceId !== access.spaceId) {
    throw new ProjectGraphError('NOT_FOUND', 'The task is unavailable.')
  }
  if (access.canRead?.(taskPageId) === false || registry.resolveReadableRevision(taskPageId, access.actorId) === undefined) {
    throw new ProjectGraphError('NOT_FOUND', 'The task is unavailable.')
  }
  return registry.snapshot(access.spaceId, access.actorId).taskMeta.find(meta => meta.pageId === taskPageId)?.revision ?? 1
}

/**
 * Principals who authored a candidate on the task: current owner, assignee, run owners, and artifact submitters.
 * @param registry - Current Space authority.
 * @param access - Trusted actor and space.
 * @param taskPageId - Task page identity.
 * @returns sorted unique principal ids.
 * @throws ProjectGraphError NOT_FOUND when the page is not a readable task in this space.
 */
export function candidateAuthors(registry: SpaceRegistry, access: ProjectGraphAccess, taskPageId: string): string[] {
  taskAgreementRevision(registry, access, taskPageId)
  const snapshot = registry.snapshot(access.spaceId, access.actorId)
  const page = snapshot.pages.find(item => item.id === taskPageId)
  const meta = snapshot.taskMeta.find(item => item.pageId === taskPageId)
  const authors = new Set<string>()
  for (const principal of [page?.assigneeAgentId, meta?.ownerPrincipalId, meta?.humanTask?.submission?.submittedBy]) {
    if (principal !== null && principal !== undefined) authors.add(principal)
  }
  for (const run of snapshot.runs) {
    if (run.taskPageId !== taskPageId) continue
    authors.add(run.ownerPrincipalId)
    for (const artifact of run.artifacts) {
      authors.add(artifact.submittedBy)
      for (const prior of artifact.evidenceHistory) authors.add(prior.submittedBy)
    }
  }
  return [...authors].sort((left, right) => left.localeCompare(right))
}

/**
 * Whether `actorId` may accept the task: they must not appear among candidate authors.
 * @param registry - Current Space authority.
 * @param access - Trusted actor and space.
 * @param taskPageId - Task page identity.
 * @param actorId - Principal offering acceptance evidence.
 * @returns authors and whether the actor is independent of them.
 */
export function independentAcceptance(
  registry: SpaceRegistry,
  access: ProjectGraphAccess,
  taskPageId: string,
  actorId: string,
): { readonly allowed: boolean; readonly authors: readonly string[] } {
  const authors = candidateAuthors(registry, access, taskPageId)
  return { allowed: !authors.includes(actorId), authors }
}

/**
 * Replace the task owner when `expectedRevision` matches the stored agreement revision.
 * @param registry - Current Space authority.
 * @param access - Trusted writer.
 * @param taskPageId - Task page identity.
 * @param expectedRevision - Agreement revision the caller read.
 * @param ownerPrincipalId - Single owner after the write.
 * @returns the stored agreement revision after the write.
 */
export async function setTaskOwner(
  registry: SpaceRegistry,
  access: ProjectGraphAccess,
  taskPageId: string,
  expectedRevision: number,
  ownerPrincipalId: string,
): Promise<number> {
  const current = taskAgreementRevision(registry, access, taskPageId)
  if (current !== expectedRevision) {
    throw new ProjectGraphError('REVISION_CONFLICT', 'The task agreement revision changed; retry with the current revision.')
  }
  if (ownerPrincipalId.trim().length === 0) {
    throw new ProjectGraphError('INVALID_ARGUMENT', 'A task owner principal id must not be empty.')
  }
  try {
    const stored = await registry.saveTask(taskPageId, expectedRevision, { ownerPrincipalId }, () => {
      if (access.canWrite?.(taskPageId) === false) {
        throw new ProjectGraphError('NOT_FOUND', 'The task is unavailable.')
      }
      registry.assertPageAction(taskPageId, access.actorId, 'write')
    }, access.actorId)
    return stored.revision
  } catch (error) {
    if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') {
      throw new ProjectGraphError('REVISION_CONFLICT', 'The task agreement revision changed; retry with the current revision.')
    }
    throw error
  }
}
