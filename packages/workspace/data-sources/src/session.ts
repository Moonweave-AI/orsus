/** Read-only Session navigation through immutable observation leases; raw tool and system events remain private. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { DataAccess, DataAdapter, DataContent, DataFailure, DataObject, DataPage, DataReference, DataResult, DataTarget, DataVersion } from '@moonweaveai/cantilune-data-tree'
import { SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import { SessionQueryError, type SessionObservation } from '@moonweaveai/cantilune-session-query'
import { SpaceStateError } from '@moonweaveai/cantilune-space'

interface SessionObject { sessionId: string; seq?: number }
const target = (scopeId: string, objectId: string): DataTarget => ({ sourceKind: 'session', scopeId, objectId })
const eventId = (sessionId: string, seq: number): string => `event:${encodeURIComponent(sessionId)}:${seq}`
const failure = (status: DataFailure['status'], message: string): DataFailure => ({ status, message })
const hash = (value: object): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const visible = (event: SessionEvent): boolean => event.type === 'assistant/message'
  || event.type === 'user/message' && event.data.source.kind === 'user'
function messageText(event: SessionEvent): string | undefined {
  const content = event.type === 'assistant/message' ? event.data.message.content
    : event.type === 'user/message' && event.data.source.kind === 'user' ? event.data.content : undefined
  return content?.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
}
function parseObject(objectId: string): SessionObject | undefined {
  if (!objectId.startsWith('event:')) return { sessionId: objectId }
  const separator = objectId.lastIndexOf(':')
  const sequence = objectId.slice(separator + 1)
  if (separator <= 6 || !/^(0|[1-9]\d*)$/.test(sequence)) return undefined
  try {
    const sessionId = decodeURIComponent(objectId.slice(6, separator)), seq = Number(sequence)
    return sessionId !== '' && Number.isSafeInteger(seq) ? { sessionId, seq } : undefined
  } catch (error) {
    if (error instanceof URIError) return undefined
    throw error
  }
}
function prefixVersion(value: DataTarget, observed: SessionObservation, cut: number): DataVersion {
  return { target: value, versionId: `prefix:${cut}`, createdAt: observed.header.createdAt,
    availability: 'metadata-only', retention: 'source' }
}
function eventObject(scopeId: string, sessionId: string, event: SessionEvent): DataObject {
  const value = target(scopeId, eventId(sessionId, event.seq))
  return { target: value, name: `${event.type === 'user/message' ? 'User' : 'Assistant'} message ${event.seq}`, kind: 'event',
    parent: target(scopeId, sessionId), mediaType: 'text/plain', identityConfidence: 'confirmed',
    version: { target: value, versionId: `event:${event.seq}`, createdAt: event.time, availability: 'readable', retention: 'source' } }
}
function cutOf(reference: DataReference, observed: SessionObservation): number | undefined {
  if (reference.selection.mode === 'current') return Number(observed.cursor)
  const match = /^prefix:(-1|0|[1-9]\d*)$/.exec(reference.selection.versionId)
  if (match === null) return undefined
  const cut = Number(match[1])
  return Number.isSafeInteger(cut) && cut <= Number(observed.cursor) ? cut : undefined
}
function windowOf(cursor: string | undefined, observed: SessionObservation,
  reverse = false): { cut: number; position: number } | undefined {
  if (cursor === undefined) return { cut: Number(observed.cursor), position: reverse ? Number(observed.cursor) : 0 }
  const match = /^(?:-1|0|[1-9]\d*):(?:-1|0|[1-9]\d*)$/.test(cursor)
  if (!match) return undefined
  const [cut, position] = cursor.split(':').map(Number)
  if (cut === undefined || position === undefined || !Number.isSafeInteger(cut) || !Number.isSafeInteger(position)
    || cut < -1 || cut > Number(observed.cursor) || position < (reverse ? -1 : 0) || position > cut + 1) return undefined
  return { cut, position }
}

/**
 * Project authorized conversations and visible messages without creating another Session log.
 * Session ids address containers; event ids are `event:<URI-encoded Session id>:<seq>`.
 * Prefix versions are metadata-only; read a selected event, or use an `event` anchor inside a pinned prefix.
 * @param ctx - Authoritative space bindings and the live/prepared Session observation service.
 * @returns Read-only source adapter with reversible change invalidations.
 */
export function sessionAdapter(ctx: Context): DataAdapter {
  const registry = ctx.spaceRegistry
  const observedScopes = new Map<string, Set<string>>()
  function permitted(access: DataAccess, value: DataTarget): boolean {
    access.authorizeSync?.(value, 'read')
    if (value.sourceKind !== 'session' || !registry.visibleSpaces(access.actorId).some(space => space.id === value.scopeId)) return false
    if (value.objectId === 'root') return true
    const object = parseObject(value.objectId)
    if (object === undefined) return false
    let ownWorkSet = false
    if (access.workSetId !== undefined) {
      const set = access.runId === undefined ? access.sessionId === undefined ? undefined : registry.getSessionWorkSet(access.sessionId)
        : registry.getRunWorkSet(access.runId)
      if (set?.id !== access.workSetId || set.authorizedBy !== access.actorId || set.spaceId !== value.scopeId) return false
      ownWorkSet = object.sessionId === access.sessionId
      const explicit = access.workingSet?.some(item => item.sourceKind === 'session' && item.scopeId === value.scopeId
        && (item.objectId === value.objectId || item.objectId === object.sessionId)) === true
      if (object.sessionId !== access.sessionId && !explicit) return false
    }
    const binding = registry.sessionBindings(access.actorId).find(binding => binding.sessionId === object.sessionId)
    if (binding !== undefined) return binding.spaceId === value.scopeId
    if (ownWorkSet) return true
    const bound = registry.getSessionWorkSet(object.sessionId) !== undefined || registry.getSessionRun(object.sessionId) !== undefined
      || registry.listSpaces().some(space => registry.listAgents(space.id).some(agent => agent.sessionId === object.sessionId))
    return access.actorId === 'owner' && !bound
  }
  async function authorized(access: DataAccess, value: DataTarget): Promise<boolean> {
    try {
      if (access.authorize !== undefined && !await access.authorize(value, 'read')) return false
      return permitted(access, value)
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }
  async function observe<T>(access: DataAccess, value: DataTarget,
    action: (observed: SessionObservation, object: SessionObject) => DataResult<T>): Promise<DataResult<T>> {
    if (!await authorized(access, value)) return failure('forbidden', 'The conversation is outside current access or the Agent work set')
    const object = parseObject(value.objectId)
    if (object === undefined || value.objectId === 'root') return failure('not_found', 'Select a conversation or visible message')
    try {
      using observed = await ctx.sessionQuery.observeSession(SessionId(object.sessionId), { projectionMode: 'none' })
      if (!await authorized(access, value)) return failure('forbidden', 'Conversation access changed while reading')
      const scopes = observedScopes.get(object.sessionId) ?? new Set<string>()
      scopes.add(value.scopeId)
      observedScopes.set(object.sessionId, scopes)
      return action(observed, object)
    } catch (error) {
      if (error instanceof SessionQueryError) return failure(error.code === 'SESSION_QUERY_SESSION_NOT_FOUND' ? 'not_found' : 'source_unavailable',
        error.code === 'SESSION_QUERY_SESSION_NOT_FOUND' ? 'The conversation is unavailable' : 'The conversation source could not be read')
      if (error instanceof SpaceStateError) return failure('forbidden', 'Conversation access is unavailable')
      throw error
    }
  }
  async function identities(access: DataAccess, scopeId: string): Promise<string[]> {
    const ids = registry.sessionBindings(access.actorId).filter(binding => binding.spaceId === scopeId).map(binding => binding.sessionId)
    if (access.sessionId !== undefined) ids.push(access.sessionId)
    const selected: string[] = []
    for (const id of new Set(ids)) if (await authorized(access, target(scopeId, id))) selected.push(id)
    return selected.sort()
  }
  const adapter: DataAdapter = {
    sourceKind: 'session',
    capabilities: { read: true, write: false, atomicReplace: false, conditionalWrite: false, rename: false,
      watch: true, historicalRead: true, contentSnapshot: true, stableIdentity: true, streaming: false },
    async authorize(access, value, action) {
      if (action === 'write') return false
      return authorized(access, value)
    },
    async stat(access, reference) {
      const value = reference.target
      if (!await authorized(access, value)) return failure('forbidden', 'The conversation is outside current access or the Agent work set')
      if (value.objectId === 'root') {
        if (reference.selection.mode !== 'current' || reference.anchor !== undefined) return failure('version_unavailable', 'Historical conversation catalogs require a retained snapshot')
        const space = registry.getSpace(value.scopeId)
        if (space === undefined) return failure('forbidden', 'The logical space is no longer available')
        return { status: 'resolved', value: { target: value, name: 'Conversations', kind: 'container', identityConfidence: 'confirmed',
          version: { target: value, versionId: hash(await identities(access, value.scopeId)), createdAt: Date.parse(space.createdAt), availability: 'metadata-only', retention: 'observed' } } }
      }
      return observe(access, value, (observed, object) => {
        if (object.seq !== undefined) {
          if (reference.anchor !== undefined) return failure('unsupported', 'Message objects do not accept another anchor')
          if (reference.selection.mode === 'pinned' && reference.selection.versionId !== `event:${object.seq}`) return failure('version_unavailable', 'The exact message version is unavailable')
          const event = observed.events[object.seq]
          if (event === undefined || !visible(event)) return failure('not_found', 'The selected event is not a visible user or assistant message')
          return { status: 'resolved', value: eventObject(value.scopeId, object.sessionId, event) }
        }
        const cut = cutOf(reference, observed)
        if (cut === undefined) return failure('version_unavailable', 'The selected immutable Session prefix is unavailable')
        if (reference.anchor !== undefined) {
          if (reference.anchor.kind !== 'event' || !/^(0|[1-9]\d*)$/.test(reference.anchor.value)) return failure('unsupported', 'Use an event anchor with a nonnegative sequence')
          const seq = Number(reference.anchor.value), event = observed.events[seq]
          if (!Number.isSafeInteger(seq) || seq > cut || event === undefined || !visible(event)) return failure('not_found', 'The visible message is absent from this Session prefix')
        }
        const binding = registry.sessionBindings(access.actorId).find(binding => binding.sessionId === object.sessionId)
        return { status: 'resolved', value: { target: value, name: binding?.name ?? object.sessionId, kind: 'session',
          parent: target(value.scopeId, 'root'), identityConfidence: 'confirmed', version: prefixVersion(value, observed, cut) } }
      })
    },
    async list(access, value, options): Promise<DataResult<DataPage<DataObject>>> {
      if (!await authorized(access, value)) return failure('forbidden', 'The conversation is outside current access or the Agent work set')
      if (value.objectId === 'root') {
        const ids = await identities(access, value.scopeId), revision = hash(ids)
        const [generation, rawOffset] = options.cursor?.split(':') ?? [revision, '0']
        if (generation !== revision || rawOffset === undefined || !/^(0|[1-9]\d*)$/.test(rawOffset)) return failure('conflict', 'The conversation catalog changed; restart its listing')
        const offset = Number(rawOffset)
        if (!Number.isSafeInteger(offset) || offset > ids.length) return failure('invalid_request', 'The conversation cursor is outside this catalog')
        const selected = ids.slice(offset, offset + options.limit), items: DataObject[] = []
        let incomplete = false
        for (const id of selected) {
          const result = await adapter.stat(access, { target: target(value.scopeId, id), selection: { mode: 'current' } })
          if (result.status === 'resolved') items.push(result.value)
          else incomplete = true
        }
        const allowed: DataObject[] = []
        for (const item of items) if (await authorized(access, item.target)) allowed.push(item)
        const next = offset + selected.length
        return { status: 'resolved', value: { items: allowed, revision, completeness: incomplete || next < ids.length || allowed.length !== items.length ? 'partial' : 'complete',
          ...(next < ids.length ? { nextCursor: `${revision}:${next}` } : {}) } }
      }
      return observe(access, value, (observed, object) => {
        if (object.seq !== undefined) return failure('unsupported', 'A message has no child objects')
        const window = windowOf(options.cursor, observed)
        if (window === undefined) return failure('invalid_request', 'The message cursor is outside the observed Session prefix')
        const end = Math.min(window.cut + 1, window.position + options.limit), items: DataObject[] = []
        for (let at = window.position; at < end; at++) {
          const event = observed.events[at]
          if (event !== undefined && visible(event)) items.push(eventObject(value.scopeId, object.sessionId, event))
        }
        return { status: 'resolved', value: { items, revision: `prefix:${window.cut}`, completeness: end <= window.cut ? 'partial' : 'complete',
          ...(end <= window.cut ? { nextCursor: `${window.cut}:${end}` } : {}) } }
      })
    },
    async read(access, reference, options): Promise<DataResult<DataContent>> {
      const resolved = await adapter.stat(access, reference)
      if (resolved.status !== 'resolved') return resolved
      return observe(access, reference.target, (observed, object) => {
        const cut = object.seq === undefined ? cutOf(reference, observed) : Number(observed.cursor)
        const seq = object.seq ?? (reference.anchor?.kind === 'event' ? Number(reference.anchor.value) : undefined)
        if (seq === undefined) return failure('unsupported', 'Browse this conversation and read one selected message; whole-history dumps are unavailable')
        const event = observed.events[seq]
        if (cut === undefined || seq > cut || event === undefined) return failure('version_unavailable', 'The exact message is unavailable in this Session prefix')
        const text = messageText(event)
        if (text === undefined) return failure('not_found', 'The selected event is not a visible user or assistant message')
        const bytes = Buffer.from(text), part = bytes.subarray(options.offset, options.offset + options.maxBytes)
        return { status: 'resolved', value: { object: resolved.value, content: part.toString('base64'), encoding: 'base64',
          offset: options.offset, totalBytes: bytes.length, truncated: options.offset + part.length < bytes.length } }
      })
    },
    async history(access, value, options): Promise<DataResult<DataPage<DataVersion>>> {
      return observe<DataPage<DataVersion>>(access, value, (observed, object) => {
        if (object.seq !== undefined) {
          if (options.cursor !== undefined) return failure('invalid_request', 'A message has one immutable version and no continuation')
          const event = observed.events[object.seq]
          return event === undefined || !visible(event) ? failure('not_found', 'The selected event is not a visible message')
            : { status: 'resolved', value: { items: [eventObject(value.scopeId, object.sessionId, event).version], completeness: 'complete' } }
        }
        const window = windowOf(options.cursor, observed, true)
        if (window === undefined) return failure('invalid_request', 'The prefix-history cursor is invalid')
        const end = Math.max(-1, window.position - options.limit), items: DataVersion[] = []
        for (let at = window.position; at > end; at--) {
          const event = observed.events[at]
          if (at === window.cut || event !== undefined && visible(event)) items.push(prefixVersion(value, observed, at))
        }
        if (window.cut === -1 && options.cursor === undefined) items.push(prefixVersion(value, observed, -1))
        return { status: 'resolved', value: { items, revision: `prefix:${window.cut}`, completeness: end >= 0 ? 'partial' : 'complete',
          ...(end >= 0 ? { nextCursor: `${window.cut}:${end}` } : {}) } }
      })
    },
    observe(listener) {
      const stopSession = ctx.on('session/event', (session) => {
        const bound = registry.getSessionWorkSet(session.id)?.spaceId ?? registry.getSessionRun(session.id)?.spaceId
        const scopes = new Set(observedScopes.get(session.id))
        if (bound !== undefined) scopes.add(bound)
        for (const scopeId of scopes) listener({ target: target(scopeId, session.id), kind: 'changed' })
      })
      const stopSpace = ctx.on('space/changed', (event) => { listener({ target: target(event.spaceId, 'root'), kind: 'rescan-required' }) })
      return () => { stopSession(); stopSpace(); observedScopes.clear() }
    },
  }
  return adapter
}
