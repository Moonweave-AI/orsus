/** Enumerate only explicitly shared Space text and caller-bound conversation evidence. */

import type { Context } from '@moonweaveai/cordis'
import { MemoryError, ResidentId, type MemoryWorkspaceSource } from '@moonweaveai/orsus-experimental-memory'
import { admitsEvidenceText, collectSessionEvidence } from '@moonweaveai/orsus-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {
  EntityFilter, WorkspaceActor, WorkspaceDomainService, WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { SessionId } from '@moonweaveai/orsus-session'
import { SessionQueryError } from '@moonweaveai/orsus-session-query'

interface WorkspaceRead {
  readonly caller: VerifiedSpaceMember
  readonly signal: AbortSignal
  readonly authorize: () => void
  readonly sharedRevision: (pageId: string, revisionId: string) => boolean
}

function sharedPage(ctx: Context, spaceId: string, pageId: string): boolean {
  const space = ctx.spaceRegistry
  const seen = new Set<string>()
  let next: string | null = pageId
  while (next !== null) {
    if (seen.has(next)) return false
    seen.add(next)
    const page = space.getPage(next)
    if (page === undefined || page.spaceId !== spaceId || page.lifecycle !== 'active'
      || page.aclMode !== 'inherit' || space.pageAudience(page.id) !== 'space') return false
    next = page.parentId
  }
  return true
}

function *pageSources(ctx: Context, read: WorkspaceRead): Iterable<MemoryWorkspaceSource> {
  const { spaceId, principalId } = read.caller
  const space = ctx.spaceRegistry
  for (const id of space.ordinaryNavigationPageIds(spaceId, principalId)) {
    read.signal.throwIfAborted()
    const page = space.getPage(id)
    if (page === undefined || (page.kind !== 'task' && page.kind !== 'content')
      || page.bodyKind !== 'prose' || !sharedPage(ctx, spaceId, id)) continue
    const readable = (): boolean => {
      const current = space.getPage(id)
      return current?.headRevisionId === page.headRevisionId && current.title === page.title
        && sharedPage(ctx, spaceId, id) && read.sharedRevision(id, page.headRevisionId)
    }
    if (!read.sharedRevision(id, page.headRevisionId)) continue
    const revision = space.resolveReadableRevision(id, principalId, page.headRevisionId)
    if (revision?.text == null || !revision.text.trim()) continue
    const text = [page.title, revision.text].filter(Boolean).join('\n')
    if (admitsEvidenceText(text)) yield { spaceId, id, kind: 'page', text, recordedAt: revision.createdAt, readable }
  }
}

/**
 * Read every page of one entity kind.
 * @param domain - workspace entities.
 * @param actor - viewer.
 * @param kind - registered kind.
 * @param filter - selection.
 * @returns the entities the viewer may read.
 */
export function *entities(
  domain: WorkspaceDomainService, actor: WorkspaceActor, kind: string, filter: EntityFilter = {},
): Iterable<WorkspaceEntity> {
  let cursor: string | null = null
  do {
    const page = domain.query(kind, cursor === null ? filter : { ...filter, cursor }, actor)
    yield* page.items
    if (cursor !== null && page.nextCursor === cursor) {
      throw new MemoryError('memory: workspace pagination did not advance', 'MEMORY_INVALID_REQUEST')
    }
    cursor = page.nextCursor
  } while (cursor !== null)
}

/**
 * Whether an entity belongs to the Space and is neither archived nor in the trash.
 * @param row - entity as read.
 * @param spaceId - Space.
 * @returns `true` for a current entity.
 */
export function active(row: WorkspaceEntity | undefined, spaceId: string): row is WorkspaceEntity {
  return row !== undefined && (row['spaceId'] === undefined || row['spaceId'] === spaceId)
    && row['archived'] !== true && row['trashed'] !== true && row['trashedAt'] == null
    && row['status'] !== 'archived' && row['status'] !== 'trashed' && row['deleted'] !== true
}

function sharedChannel(ctx: Context, row: WorkspaceEntity | undefined, spaceId: string): boolean {
  if (!active(row, spaceId) || row['kind'] !== 'group') return false
  const members = row['members']
  if (!Array.isArray(members)) return false
  const readers = new Set(ctx.spaceRegistry.listMembers(spaceId)
    .filter(member => member.status === 'active').map(member => member.principalId))
  if (![...readers].every(id => members.includes(id))) return false
  // Human-only groups have no Space owner. Their visibility in one sidebar cannot establish a sharing scope.
  const agents = members.filter(id => typeof id !== 'string' || !readers.has(id))
  return agents.length > 0 && agents.every(id => typeof id === 'string'
    && ctx.residents.get(ResidentId(id))?.charter.personaPage.spaceId === spaceId)
}

function *domainSources(ctx: Context, read: WorkspaceRead): Iterable<MemoryWorkspaceSource> {
  const domain = ctx.get('workspaceDomain')
  if (domain === undefined) return
  const { spaceId, principalId } = read.caller
  const actor: WorkspaceActor = { kind: 'human', spaceId, id: principalId }
  const kinds = new Set(domain.listKinds())
  for (const kind of ['project', 'task', 'goal'] as const) {
    if (!kinds.has(kind)) continue
    const fields = kind === 'project' ? ['name', 'description', 'goal', 'kr'] : ['title', 'desc']
    for (const row of entities(domain, actor, kind)) {
      read.signal.throwIfAborted()
      if (!active(row, spaceId)) continue
      const text = fields.map(field => row[field]).filter((field): field is string => typeof field === 'string' && field.trim() !== '').join('\n')
      if (!admitsEvidenceText(text)) continue
      yield {
        spaceId, id: row.id, kind, text, recordedAt: null,
        readable: () => {
          const current = domain.get(kind, row.id, actor)
          return active(current, spaceId) && current.rev === row.rev && fields.every(field => row[field] === current[field])
        },
      }
    }
  }
  if (!kinds.has('group') || !kinds.has('message')) return
  for (const group of entities(domain, actor, 'group', { where: { trashed: false } })) {
    if (!sharedChannel(ctx, group, spaceId)) continue
    for (const message of entities(domain, actor, 'message', { where: { conv: group.id } })) {
      read.signal.throwIfAborted()
      const text = message['text']
      const at = message['at']
      if (message['conv'] !== group.id || !active(message, spaceId) || typeof text !== 'string' || !admitsEvidenceText(text)) continue
      yield {
        spaceId, id: message.id, kind: 'message', text,
        recordedAt: typeof at === 'number' && Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString() : null,
        readable: () => {
          if (!sharedChannel(ctx, domain.get('group', group.id, actor), spaceId)) return false
          const current = domain.get('message', message.id, actor)
          return active(current, spaceId) && current['conv'] === group.id && current['text'] === text
        },
      }
    }
  }
}

/**
 * Open sources lazily, without loading unbound local history or private user files.
 * @param ctx - Registered Space, workspace entity and Session providers.
 * @param read - The authenticated reader, cancellation and access checks for this request.
 * @returns A stream of revisions whose sharing policy can be checked again before commit.
 */
export async function *workspaceSources(ctx: Context, read: WorkspaceRead): AsyncIterable<MemoryWorkspaceSource> {
  const { spaceId, principalId } = read.caller
  const { signal } = read
  read.authorize()
  yield* pageSources(ctx, read)
  read.authorize()
  yield* domainSources(ctx, read)
  const bound = () => ctx.spaceRegistry.sessionBindings(principalId)
    .filter(binding => binding.spaceId === spaceId && binding.purpose === 'conversation')
  for (const binding of bound()) {
    read.authorize()
    const sessionId = SessionId(binding.sessionId)
    const readable = (): boolean => ctx.get('residentBindings')?.boundResidentId(sessionId) === undefined
      && bound().some(current => current.sessionId === sessionId && current.agentId === binding.agentId)
    if (!readable()) continue
    let cut
    try {
      cut = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    } catch (error) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') continue
      throw error
    }
    try {
      read.authorize()
      if (!readable() || cut.header.parentSession !== undefined) continue
      const evidence = collectSessionEvidence(cut.events.slice(cut.inheritedEventCount))
      for (const source of evidence.values()) {
        yield {
          spaceId, id: String(source.seq), kind: 'session', sessionId, text: source.text,
          role: source.role, speaker: source.speaker, recordedAt: source.at.toISOString(), readable,
        }
      }
    } finally {
      cut[Symbol.dispose]()
    }
  }
}
