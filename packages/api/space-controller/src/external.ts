/** Retrieve external page content through the configured Web provider before committing a revision. */
import { createHash } from 'node:crypto'
import { WebError, type WebRuntime } from '@moonweaveai/cantilune-web'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import { SpaceStateError, SpaceRevisionConflictError } from '@moonweaveai/cantilune-space'

/**
 * Refresh an external page without trusting caller-supplied content or digests.
 * Network errors, incomplete responses, and HTTP failures leave its existing revision intact.
 * @param registry - authoritative page ledger.
 * @param web - configured retrieval service and its network policy.
 * @param pageId - external page to refresh.
 * @param expectedHeadId - revision displayed before the user requested refresh.
 * @param actorId - actor with write access.
 * @param signal - operation cancellation and timeout.
 * @returns the stored revision id, or null after a concurrent edit produces a conflict.
 */
export async function refreshExternalPage(
  registry: SpaceRegistry, web: WebRuntime, pageId: string, expectedHeadId: string, actorId: string, signal: AbortSignal,
): Promise<string | null> {
  const page = registry.getPage(pageId)
  if (page === undefined) throw new SpaceStateError('page/not-found', 'external page is unavailable')
  registry.assertPageAction(pageId, actorId, 'write')
  if (page.bodyKind !== 'external') throw new SpaceStateError('page/forbidden', 'page is not an external resource')
  if (page.headRevisionId !== expectedHeadId) throw new SpaceRevisionConflictError(pageId, expectedHeadId, page.headRevisionId)
  const head = registry.listRevisions(pageId).find(revision => revision.id === expectedHeadId)
  if (head?.externalUri == null) throw new SpaceStateError('page/not-found', 'external page has no source address')
  const result = await web.fetch({ url: head.externalUri }, signal)
  signal.throwIfAborted()
  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw new WebError(`external page refresh returned HTTP ${result.statusCode}; the saved revision was retained`, 'SPACE_EXTERNAL_HTTP')
  }
  if (result.truncated) throw new WebError('external page exceeded the retrieval limit; the saved revision was retained', 'SPACE_EXTERNAL_INCOMPLETE')
  const content = result.body.content
  const digest = createHash('sha256').update(content, 'utf8').digest('hex')
  const revision = await registry.syncExternal(pageId, expectedHeadId, result.url, head.syncCursor, digest, actorId, content)
  return revision?.id ?? null
}
