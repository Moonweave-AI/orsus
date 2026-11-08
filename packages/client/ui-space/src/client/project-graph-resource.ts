/** Bounded project queries share the resource lifetime and current-person checks of other Teams views. */
import type { Context } from '@moonweaveai/cordis'
import type { ResourceProvider } from '@moonweaveai/dsh-client-resources/client'
import type { ProjectGraphResult } from '@moonweaveai/dsh-project-graph/types'
import { RemoteError, remoteErrorOf } from '@moonweaveai/dsh-typert-protocol'
import { projectGraphEdgeKinds, projectGraphNodeKinds } from './project-graph-presentation.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface ResourceProtocolMap { /** Authorized bounded project relationships. */ 'project-graph': ProjectGraphResult }
}

/**
 * Name one overview, neighborhood or exact-node query without copying project content.
 * @param spaceId - active space.
 * @param actorId - current person.
 * @param projectId - authorized project.
 * @param options - focus, cursor and relation filters.
 * @returns canonical query address.
 */
export function projectGraphAddress(spaceId: string, actorId: string, projectId: string, options: Record<string, string> = {}): string {
  return `dsh-resource://project-graph/query?${new URLSearchParams({ spaceId, actorId, projectId, ...options })}`
}

/**
 * Refresh a bounded graph query after commits; suppress late results and release subscriptions on resource close.
 * @param remote - generated graph query methods.
 * @param subscribe - space commit and connection notifications.
 * @param currentActor - person whose access the host currently uses.
 * @returns a resource provider that never publishes results for a previous person.
 */
export function projectGraphResourceProvider(remote: Pick<Context['remote']['space'], 'graphOverview' | 'graphExpand' | 'graphInspect'>,
  subscribe: (listener: () => void) => () => void, currentActor: () => string): ResourceProvider<'project-graph'> {
  return { protocol: 'project-graph', async *open(address, { signal }) {
    const parameters = new URL(address).searchParams
    const actorId = parameters.get('actorId') ?? ''
    const request = { spaceId: parameters.get('spaceId') ?? '', projectId: parameters.get('projectId') ?? '',
      ...(parameters.has('cursor') ? { cursor: parameters.get('cursor') ?? '' } : {}) }
    const focus = parameters.get('focus'), nodeId = parameters.get('nodeId')
    const nodeKind = projectGraphNodeKinds.find(kind => kind === parameters.get('nodeKind'))
    const edgeKind = projectGraphEdgeKinds.find(kind => kind === parameters.get('edgeKind'))
    const filters = { ...(parameters.has('query') ? { query: parameters.get('query') ?? '' } : {}),
      ...(nodeKind === undefined ? {} : { nodeKinds: [nodeKind] }), ...(edgeKind === undefined ? {} : { edgeKinds: [edgeKind] }),
      ...(parameters.has('ownerId') ? { ownerId: parameters.get('ownerId') ?? '' } : {}),
      ...(parameters.has('phaseId') ? { phaseId: parameters.get('phaseId') ?? '' } : {}),
      ...(parameters.has('state') ? { state: parameters.get('state') ?? '' } : {}) }
    let changed = true
    let wake = Promise.withResolvers<void>()
    const notify = (): void => { changed = true; wake.resolve() }
    const stop = subscribe(notify)
    let released = false
    const release = (): void => {
      if (released) return
      released = true; stop(); signal.removeEventListener('abort', abort)
    }
    const abort = (): void => { notify(); release() }
    signal.addEventListener('abort', abort, { once: true })
    const aborted = (): boolean => signal.aborted
    try {
      while (!aborted() && actorId === currentActor()) {
        if (!changed) await wake.promise
        if (aborted() || actorId !== currentActor()) return
        changed = false; wake = Promise.withResolvers<void>()
        try {
          if (parameters.has('nodeKind') && nodeKind === undefined || parameters.has('edgeKind') && edgeKind === undefined) {
            throw new RemoteError('gateway/bad-request', 'Unknown project graph filter', {})
          }
          const result = nodeId !== null ? await remote.graphInspect({ ...request, nodeId })
            : focus !== null ? await remote.graphExpand({ ...request, focus, depth: 1, direction: 'both' })
              : await remote.graphOverview({ ...request, ...filters })
          if (!aborted() && actorId === currentActor()) yield result
        } catch (error) {
          if (!aborted() && actorId === currentActor()) yield { ok: false, error: remoteErrorOf(error)
            ?? new RemoteError('gateway/bad-request', error instanceof Error ? error.message : String(error), {}) }
        }
      }
    } finally { release() }
  } }
}
