/** Permission-filtered Teams queries through the shared client resource lifecycle. */
import type { ResourceProvider, ResourceSnapshot } from '@moonweaveai/cantilune-client-resources/client'
import type { Context } from '@moonweaveai/cordis'
import type { TeamOverview, SpaceReviewState, SpaceProjectExecutionState, SpaceTaskRunMetrics } from '@moonweaveai/cantilune-api-space-controller/types'
import type { TeamTask, TeamTaskGroup, TeamTaskPage, TeamActivityPage, TaskOutputHistoryPage, VerificationTargetView, VerificationHistory, ReferenceSourceGroup } from '@moonweaveai/cantilune-space/types'
import { RemoteError, remoteErrorOf } from '@moonweaveai/cantilune-typert-protocol'
import type { RemoteResult } from '@moonweaveai/cantilune-typert-protocol'

type TeamResource = { readonly kind: 'overview'; readonly value: TeamOverview }
  | { readonly kind: 'tasks'; readonly value: TeamTaskPage }
  | { readonly kind: 'activity'; readonly value: TeamActivityPage }
  | { readonly kind: 'task'; readonly value: TeamTask | null }
  | { readonly kind: 'review'; readonly value: SpaceReviewState }
  | { readonly kind: 'project-execution'; readonly value: SpaceProjectExecutionState }
  | { readonly kind: 'task-output-history'; readonly value: TaskOutputHistoryPage }
  | { readonly kind: 'task-run-metrics'; readonly value: SpaceTaskRunMetrics | null }
  | { readonly kind: 'verification-targets'; readonly value: readonly VerificationTargetView[] }
  | { readonly kind: 'verification-history'; readonly value: VerificationHistory }
  | { readonly kind: 'reference-sources'; readonly value: readonly ReferenceSourceGroup[] }

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface ResourceProtocolMap { /** Teams views filtered for the current person. */ team: TeamResource }
}

/**
 * Hide retained Teams content when the Host withdraws access.
 * @param resource - shared resource state, which can retain a value after failure.
 * @returns whether the last value must be hidden rather than shown with a transport warning.
 */
export function teamResourceDenied(resource: ResourceSnapshot<unknown>): boolean {
  return resource.status === 'failed' && (resource.failure?.code === 'teams/forbidden'
    || resource.failure?.code === 'space/forbidden'
    || resource.failure?.code === 'remote-access/denied')
}

/**
 * Encode one Teams resource without opening or retaining an execution Session.
 * @param spaceId - current space.
 * @param actorId - current authorized person.
 * @param kind - requested projection.
 * @param options - member, group, cursor, and search filters.
 * @returns the canonical resource address.
 */
export function teamAddress(spaceId: string, actorId: string, kind: TeamResource['kind'] | 'history',
  options: Record<string, string> = {}): string {
  const parameters = new URLSearchParams({ spaceId, actorId, ...options })
  return `dsh-resource://team/${kind}?${parameters}`
}

/**
 * Bind Teams reads to the existing Remote and space change notifications.
 * @param remote - generated Teams methods.
 * @param subscribe - updates after space commits and connection resets.
 * @param currentActor - current person; stale addresses cannot read as an earlier person.
 * @returns the shared-resource provider with cancellation and retained-error behavior.
 */
export function teamResourceProvider(remote: Pick<Context['remote']['teams'], 'overview' | 'tasks' | 'task' | 'history' | 'activity'>
  & Pick<Context['remote']['space'], 'nativeReviewState' | 'nativeProjectState' | 'taskOutputHistory' | 'taskRunMetrics' | 'verificationTargets' | 'verificationHistory' | 'referenceSources'>,
subscribe: (listener: () => void) => () => void,
currentActor: () => string): ResourceProvider<'team'> {
  return { protocol: 'team', async *open(address, { signal }) {
    const url = new URL(address)
    const spaceId = url.searchParams.get('spaceId') ?? ''
    const actorId = url.searchParams.get('actorId') ?? ''
    const memberId = url.searchParams.get('memberId') ?? undefined
    const cursor = url.searchParams.get('cursor')
    let changed = true
    let wake = Promise.withResolvers<void>()
    const notify = (): void => { changed = true; wake.resolve() }
    const stop = subscribe(notify)
    // Model steps commit in the Session log independently of Space change notifications.
    const timer = url.pathname === '/task-run-metrics' && url.searchParams.get('live') === '1'
      ? setInterval(notify, 2_000) : undefined
    signal.addEventListener('abort', notify, { once: true })
    const aborted = (): boolean => signal.aborted
    try {
      while (!aborted()) {
        if (!changed) { await wake.promise; if (aborted()) return }
        changed = false; wake = Promise.withResolvers<void>()
        if (actorId !== currentActor()) return
        let result: RemoteResult<TeamResource>
        try {
          if (url.pathname === '/reference-sources') {
            const response = await remote.referenceSources({ pageId: url.searchParams.get('pageId') ?? '', actorId, history: true })
            result = response.ok ? { ok: true, value: { kind: 'reference-sources', value: response.value } } : response
          } else if (url.pathname === '/task-output-history') {
            const response = await remote.taskOutputHistory({ taskId: url.searchParams.get('taskId') ?? '', actorId, cursor })
            result = response.ok ? { ok: true, value: { kind: 'task-output-history', value: response.value } } : response
          } else if (url.pathname === '/task-run-metrics') {
            const response = await remote.taskRunMetrics({ taskId: url.searchParams.get('taskId') ?? '',
              runId: url.searchParams.get('runId') ?? '', actorId }, signal)
            result = response.ok ? { ok: true, value: { kind: 'task-run-metrics', value: response.value } } : response
          } else if (url.pathname === '/review') {
            const response = await remote.nativeReviewState({ taskId: url.searchParams.get('taskId') ?? '' })
            result = response.ok ? { ok: true, value: { kind: 'review', value: response.value } } : response
          } else if (url.pathname === '/verification-targets') {
            const response = await remote.verificationTargets({ projectId: url.searchParams.get('projectId') ?? '', actorId })
            result = response.ok ? { ok: true, value: { kind: 'verification-targets', value: response.value } } : response
          } else if (url.pathname === '/verification-history') {
            const response = await remote.verificationHistory({ targetId: url.searchParams.get('targetId') ?? '', actorId,
              ...(cursor === null ? {} : { cursor }) })
            result = response.ok ? { ok: true, value: { kind: 'verification-history', value: response.value } } : response
          } else if (url.pathname === '/project-execution') {
            const response = await remote.nativeProjectState({ projectId: url.searchParams.get('projectId') ?? '' })
            result = response.ok ? { ok: true, value: { kind: 'project-execution', value: response.value } } : response
          } else if (url.pathname === '/overview') {
            const response = await remote.overview({ spaceId, actorId })
            result = response.ok ? { ok: true, value: { kind: 'overview', value: response.value } } : response
          } else if (url.pathname === '/task') {
            const response = await remote.task({ spaceId, actorId, pageId: url.searchParams.get('pageId') ?? '' })
            result = response.ok ? { ok: true, value: { kind: 'task', value: response.value.task } } : response
          } else if (url.pathname === '/history') {
            const response = await remote.history({ spaceId, actorId, ...(memberId === undefined ? {} : { memberId }),
              cursor, query: url.searchParams.get('query') ?? '' })
            result = response.ok ? { ok: true, value: { kind: 'tasks', value: response.value } } : response
          } else if (url.pathname === '/tasks') {
            const group = url.searchParams.get('group')
            if (group !== 'needsAttention' && group !== 'inProgress' && group !== 'notStarted' && group !== 'recentComplete') {
              throw new RemoteError('gateway/bad-request', 'Invalid task group', {})
            }
            const response = await remote.tasks({ spaceId, actorId, group: group satisfies TeamTaskGroup,
              ...(memberId === undefined ? {} : { memberId }), cursor, query: url.searchParams.get('query') ?? '' })
            result = response.ok ? { ok: true, value: { kind: 'tasks', value: response.value } } : response
          } else {
            const response = await remote.activity({ spaceId, actorId,
              ...(memberId === undefined ? {} : { memberId }), cursor })
            result = response.ok ? { ok: true, value: { kind: 'activity', value: response.value } } : response
          }
        } catch (error) {
          result = { ok: false, error: remoteErrorOf(error)
            ?? new RemoteError('gateway/bad-request', error instanceof Error ? error.message : String(error), {}) }
        }
        if (!aborted() && actorId === currentActor()) yield result
      }
    } finally {
      clearInterval(timer)
      stop()
      signal.removeEventListener('abort', notify)
    }
  } }
}
