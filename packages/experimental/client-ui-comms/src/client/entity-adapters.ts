/**
 * Polymorphic Tier 1/2/3 entity adapters for communication kinds (`session`, `group`, `message`),
 * backed by `ctx.workspaceStore` and live client session metadata.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/client/entity-adapters
 */

import { createElement } from 'react'
import { stripEntityRefLinksToText, truncateEntitySafeText } from '@moonweaveai/orsus-entity-ref/types'
import { formatReadableSessionTitle, isOpaqueIdentifier } from '@moonweaveai/orsus-api-session-controller/client'
import { EntityHoverFrame, EntityRichText, type EntityStatusTone } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  EntityRegistryService,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { KindName, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { GroupEntity, MessageEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { MessagesT } from '../messages/types.ts'
import { countText, dmPeer, hhmm } from '../messages/model.ts'
import type { SessionTranslate } from '../session/translate.ts'

/** Options accepted when focusing a Messages channel from an entity chip or deep link. */
export interface OpenChannelOptions {
  /** Optional message id inside the channel to scroll into view and highlight. */
  readonly messageId?: string | undefined
}

/** Minimal live session metadata exposed by `ctx.sessions` for human-readable title resolution. */
export interface LiveSessionInfo {
  readonly id?: string | undefined
  readonly title?: string | undefined
  readonly running?: boolean | undefined
}

/** Optional live sessions controller face consulted when a session is absent from workspaceStore. */
export interface LiveSessionsFace {
  readonly list?: {
    getSnapshot(): {
      readonly phase?: string | undefined
      readonly byId?: Readonly<Record<string, LiveSessionInfo | undefined>> | undefined
    }
    subscribe?(listener: () => void): () => void
  } | undefined
  binding?(sessionId: string): {
    readonly session?: {
      getSnapshot?(): { readonly title?: string | undefined; readonly running?: boolean | undefined }
    } | undefined
  } | undefined
}

/** Options required to register communication entity adapters on `entityRegistry`. */
export interface CommsEntityAdapterOptions {
  readonly store: WorkspaceStore
  readonly entityRegistry: EntityRegistryService
  readonly self: () => string
  readonly tMessages: MessagesT
  readonly tSession: SessionTranslate
  readonly getLiveSessions: () => LiveSessionsFace | undefined
  readonly openSession: (sessionId: string) => void
  readonly openChannel: (channelId: string, options?: OpenChannelOptions) => void
}

function cleanHumanTitle(candidate: string | undefined, fallback: string): string {
  if (candidate === undefined) return fallback
  const collapsed = candidate.replace(/\s+/gu, ' ').trim()
  return formatReadableSessionTitle(collapsed, fallback)
}

function stripEntityMarkdownForTitle(value: string): string {
  return stripEntityRefLinksToText(value)
}

function truncateText(value: string, max: number): string {
  const clean = value.replace(/\s+/gu, ' ').trim()
  return truncateEntitySafeText(clean, max)
}

interface CommsKindMap {
  readonly person: PersonEntity
  readonly session: SessionEntity
  readonly group: GroupEntity
  readonly message: MessageEntity
}

function allOf<K extends keyof CommsKindMap>(store: WorkspaceStore, kind: K): readonly CommsKindMap[K][] {
  if (typeof store.all === 'function') {
    const list: unknown = store.all(kind)
    if (Array.isArray(list)) return list as readonly CommsKindMap[K][]
  }
  if (typeof store.getSnapshot === 'function') {
    const kinds = store.getSnapshot().kinds as Readonly<Record<string, { readonly items?: readonly CommsKindMap[K][] } | undefined>>
    const items = kinds[kind]?.items
    if (items !== undefined) return items
  }
  return []
}

function isKindReady(store: WorkspaceStore, kind: string): boolean {
  if (typeof store.getSnapshot === 'function') {
    const kinds = store.getSnapshot().kinds as Readonly<Record<string, { readonly status?: string } | undefined>>
    return kinds[kind]?.status === 'ready'
  }
  return true
}

function safeLoad(store: WorkspaceStore, kind: string): Promise<void> {
  if (typeof store.load !== 'function') return Promise.resolve()
  return Promise.resolve(store.load(kind as KindName)).catch((_loadErr: unknown) => {
    // Store load failure falls back cleanly to localized labels without throwing.
  })
}

/**
 * Up to `limit` candidates of `items`, in order. `candidateOf` receives the trimmed, lowercased query and returns
 * undefined for an item that is hidden or does not match.
 */
function searchCandidates<T>(
  items: readonly T[],
  query: string,
  limit: number,
  candidateOf: (item: T, q: string) => EntitySearchCandidate | undefined,
): readonly EntitySearchCandidate[] {
  const q = query.trim().toLowerCase()
  const out: EntitySearchCandidate[] = []
  for (const item of items) {
    const candidate = candidateOf(item, q)
    if (candidate === undefined) continue
    out.push(candidate)
    if (out.length >= limit) break
  }
  return out
}

function sessionStatusTone(status: SessionEntity['status']): EntityStatusTone {
  switch (status) {
    case 'running': return 'info'
    case 'waiting': return 'warning'
    case 'idle': return 'success'
    case 'closed': return 'neutral'
  }
}

function sessionStatusLabel(tSession: SessionTranslate, status: SessionEntity['status']): string {
  switch (status) {
    case 'running': return tSession('running')
    case 'waiting': return tSession('needsApproval')
    case 'idle': return tSession('idle')
    case 'closed': return tSession('closed')
  }
}

function personNameOf(store: WorkspaceStore, id: string | undefined): string | undefined {
  if (id === undefined || id.trim() === '') return undefined
  const found = allOf(store, 'person').find(person => person.id === id)
  return found !== undefined && found.name.trim() !== '' ? found.name.trim() : undefined
}

function groupDisplayName(
  group: GroupEntity,
  store: WorkspaceStore,
  selfId: string,
  tMessages: MessagesT,
): string {
  if (group.kind === 'dm') {
    const peer = dmPeer(group, selfId)
    const peerName = personNameOf(store, peer)
    if (peerName !== undefined) return peerName
    if (group.name.trim() !== '') return group.name.trim()
    return tMessages('entity.dmFallback')
  }
  return group.name.trim() !== '' ? group.name.trim() : tMessages('entity.groupFallback')
}

/**
 * Register polymorphic `session`, `group`, and `message` entity adapters on `entityRegistry`.
 * @param options - store, registry, translators, live session accessor, and openers.
 * @returns disposer unregistering all three communication entity adapters.
 */
export function registerCommsEntityAdapters(options: CommsEntityAdapterOptions): () => void {
  const { store, entityRegistry, self, tMessages, tSession, getLiveSessions, openSession, openChannel } = options

  const subscribeStore = (listener: () => void): (() => void) => {
    const unsubStore = typeof store.subscribe === 'function' ? store.subscribe(listener) : undefined
    return () => { unsubStore?.() }
  }

  const subscribeSessionSources = (listener: () => void): (() => void) => {
    const unsubStore = typeof store.subscribe === 'function' ? store.subscribe(listener) : undefined
    const liveList = getLiveSessions()?.list
    const unsubLive = typeof liveList?.subscribe === 'function' ? liveList.subscribe(listener) : undefined
    return () => {
      unsubLive?.()
      unsubStore?.()
    }
  }

  const findWorkSession = (id: string): SessionEntity | undefined =>
    allOf(store, 'session').find(item => item.sessionId === id || item.id === id)

  const readLiveSessionTitle = (
    id: string,
  ): { readonly title?: string | undefined; readonly running?: boolean | undefined } | undefined => {
    const live = getLiveSessions()
    if (live === undefined) return undefined
    const entry = live.list?.getSnapshot().byId?.[id]
    if (entry !== undefined) return { title: entry.title, running: entry.running }
    const bound = live.binding?.(id)?.session?.getSnapshot?.()
    if (bound !== undefined) return { title: bound.title, running: bound.running }
    return undefined
  }

  const buildSessionSnapshot = (id: string, resolvedAfterLoad: boolean): EntitySnapshot | undefined => {
    if (id.startsWith('chat:')) {
      const channelId = id.slice('chat:'.length)
      const group = allOf(store, 'group').find(item => item.id === channelId)
      if (group !== undefined) {
        return {
          status: group.trashed ? 'deleted' : 'ready',
          kind: 'session',
          id,
          title: groupDisplayName(group, store, self(), tMessages),
          badge: group.kind === 'dm' ? tMessages('direct') : tMessages('groups'),
          icon: 'group',
        }
      }
    }
    const work = findWorkSession(id)
    const productId = work?.sessionId ?? id
    const liveInfo = readLiveSessionTitle(productId) ?? (productId === id ? undefined : readLiveSessionTitle(id))
    const fallback = tMessages('entity.sessionFallback')

    if (work === undefined && liveInfo === undefined) {
      if (!resolvedAfterLoad && !isKindReady(store, 'session')) return undefined
      return {
        status: 'ready',
        kind: 'session',
        id,
        title: fallback,
        icon: 'session',
      }
    }

    const title = cleanHumanTitle(work?.title, cleanHumanTitle(liveInfo?.title, fallback))
    const agentName = personNameOf(store, work?.agent)
    const statusLabel = work !== undefined
      ? sessionStatusLabel(tSession, work.status)
      : liveInfo?.running === true
        ? tSession('running')
        : undefined
    const statusTone: EntityStatusTone | undefined = work !== undefined
      ? sessionStatusTone(work.status)
      : liveInfo?.running === true
        ? 'info'
        : 'neutral'
    const subtitleParts = [agentName, work?.task].filter((part): part is string => part !== undefined && part !== '')
    return {
      status: 'ready',
      kind: 'session',
      id,
      title,
      ...(statusLabel === undefined ? {} : { badge: statusLabel }),
      ...(subtitleParts.length === 0 ? {} : { subtitle: subtitleParts.join(' · ') }),
      statusTone,
      icon: 'session',
    }
  }

  const buildGroupSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const group = allOf(store, 'group').find(item => item.id === id)
    if (group === undefined) {
      return missingIfLoaded || isKindReady(store, 'group')
        ? { status: 'missing', kind: 'group', id, title: tMessages('entity.groupFallback'), icon: 'group' }
        : undefined
    }
    const title = groupDisplayName(group, store, self(), tMessages)
    if (group.trashed) {
      return { status: 'deleted', kind: 'group', id: group.id, title, icon: 'group' }
    }
    const outcome = group.outcome?.trim()
    const subtitle = outcome !== undefined && outcome !== ''
      ? outcome
      : countText(tMessages, 'count.members', group.members.length)
    const statusTone: EntityStatusTone = group.needs ? 'warning' : group.unread > 0 ? 'info' : 'neutral'
    return {
      status: 'ready',
      kind: 'group',
      id: group.id,
      title,
      badge: group.kind === 'dm' ? tMessages('direct') : tMessages('groups'),
      subtitle,
      statusTone,
      icon: 'group',
    }
  }

  const buildMessageSnapshot = (id: string, missingIfLoaded: boolean): EntitySnapshot | undefined => {
    const message = allOf(store, 'message').find(item => item.id === id)
    if (message === undefined) {
      return missingIfLoaded || isKindReady(store, 'message')
        ? { status: 'missing', kind: 'message', id, title: tMessages('entity.messageFallback'), icon: 'message' }
        : undefined
    }
    const authorName = personNameOf(store, message.from) ?? tMessages('member')
    const parentGroup = allOf(store, 'group').find(item => item.id === message.conv)
    const channelName = parentGroup === undefined ? undefined : groupDisplayName(parentGroup, store, self(), tMessages)
    const subtitle = channelName === undefined
      ? authorName
      : tMessages('entity.messageAuthor', { author: authorName, channel: channelName })
    if (message.deleted) {
      return {
        status: 'deleted',
        kind: 'message',
        id: message.id,
        title: tMessages('messageDeleted'),
        subtitle,
        icon: 'message',
      }
    }
    const trimmed = message.text.trim()
    const plainTitle = stripEntityMarkdownForTitle(trimmed).trim()
    const title = plainTitle === '' ? tMessages('entity.messageFallback') : truncateText(plainTitle, 80)
    const excerpt = trimmed === '' ? undefined : truncateText(trimmed, 200)
    return {
      status: 'ready',
      kind: 'message',
      id: message.id,
      title,
      subtitle,
      badge: hhmm(message.at),
      ...(excerpt === undefined ? {} : { excerpt }),
      icon: 'message',
    }
  }

  const disposers: Array<() => void> = [
    entityRegistry.register({
      kind: 'session',
      peek: id => buildSessionSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'session'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildSessionSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      subscribe: subscribeSessionSources,
      search: (query, limit): readonly EntitySearchCandidate[] => {
        const q = query.trim().toLowerCase()
        const seen = new Set<string>()
        const out: EntitySearchCandidate[] = []
        const fallback = tMessages('entity.sessionFallback')

        for (const work of allOf(store, 'session')) {
          const targetId = work.sessionId ?? work.id
          if (targetId.startsWith('resident-') || seen.has(targetId)) continue
          const title = cleanHumanTitle(work.title, fallback)
          const agentName = personNameOf(store, work.agent)
          if (q !== '' && !title.toLowerCase().includes(q) && !(agentName?.toLowerCase().includes(q) ?? false)) continue
          seen.add(targetId)
          out.push({
            kind: 'session',
            id: targetId,
            title,
            badge: sessionStatusLabel(tSession, work.status),
            ...(agentName === undefined ? {} : { subtitle: agentName }),
            icon: 'session',
          })
          if (out.length >= limit) return out
        }

        const liveById = getLiveSessions()?.list?.getSnapshot().byId
        if (liveById !== undefined) {
          for (const [sid, info] of Object.entries(liveById)) {
            if (info === undefined || sid.startsWith('resident-') || seen.has(sid)) continue
            const title = cleanHumanTitle(info.title, fallback)
            if (q !== '' && !title.toLowerCase().includes(q)) continue
            seen.add(sid)
            out.push({
              kind: 'session',
              id: sid,
              title,
              ...(info.running === true ? { badge: tSession('running') } : {}),
              icon: 'session',
            })
            if (out.length >= limit) break
          }
        }
        return out
      },
      open: (ref) => {
        const work = findWorkSession(ref.id)
        const targetId = work?.sessionId ?? ref.id
        if (targetId.startsWith('chat:')) {
          const anchor = ref.anchor?.trim()
          openChannel(targetId.slice('chat:'.length), anchor ? { messageId: anchor } : undefined)
          return
        }
        if (targetId.startsWith('resident-') || (isOpaqueIdentifier(targetId) && work === undefined && getLiveSessions()?.list?.getSnapshot().byId?.[targetId] === undefined && getLiveSessions()?.binding?.(targetId) === undefined)) {
          return
        }
        openSession(targetId)
      },
    }),

    entityRegistry.register({
      kind: 'group',
      peek: id => buildGroupSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'group'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildGroupSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      subscribe: subscribeStore,
      search: (query, limit) => searchCandidates(allOf(store, 'group'), query, limit, (group, q) => {
        if (group.trashed) return undefined
        const title = groupDisplayName(group, store, self(), tMessages)
        const outcome = group.outcome?.trim() ?? ''
        if (q !== '' && !title.toLowerCase().includes(q) && !outcome.toLowerCase().includes(q)) return undefined
        return {
          kind: 'group',
          id: group.id,
          title,
          badge: group.kind === 'dm' ? tMessages('direct') : tMessages('groups'),
          subtitle: outcome !== '' ? outcome : countText(tMessages, 'count.members', group.members.length),
          icon: 'group',
        }
      }),
      open: (ref) => {
        const anchor = ref.anchor?.trim()
        openChannel(ref.id, anchor ? { messageId: anchor } : undefined)
      },
    }),

    entityRegistry.register({
      kind: 'message',
      peek: id => buildMessageSnapshot(id, false),
      fetchBatch: async (ids) => {
        await Promise.all([safeLoad(store, 'message'), safeLoad(store, 'group'), safeLoad(store, 'person')])
        const out = new Map<string, EntitySnapshot>()
        for (const id of ids) {
          const snap = buildMessageSnapshot(id, true)
          if (snap !== undefined) out.set(id, snap)
        }
        return out
      },
      subscribe: subscribeStore,
      search: (query, limit) => searchCandidates(allOf(store, 'message'), query, limit, (message, q) => {
        if (message.deleted) return undefined
        const authorName = personNameOf(store, message.from) ?? tMessages('member')
        if (q !== '' && !message.text.toLowerCase().includes(q) && !authorName.toLowerCase().includes(q)) return undefined
        const plainTitle = stripEntityMarkdownForTitle(message.text).trim()
        const title = plainTitle === '' ? tMessages('entity.messageFallback') : truncateText(plainTitle, 80)
        return {
          kind: 'message',
          id: message.id,
          title,
          subtitle: authorName,
          badge: hhmm(message.at),
          icon: 'message',
        }
      }),
      renderHover: ({ snapshot }) => createElement(
        EntityHoverFrame,
        {
          kind: snapshot.icon ?? 'message',
          title: snapshot.title,
          ...(snapshot.subtitle === undefined ? {} : { subtitle: snapshot.subtitle }),
          ...(snapshot.badge === undefined ? {} : { badge: snapshot.badge }),
          ...(snapshot.statusTone === undefined ? {} : { statusTone: snapshot.statusTone }),
        },
        snapshot.excerpt !== undefined && snapshot.excerpt !== ''
          ? createElement(EntityRichText, { text: snapshot.excerpt, interactive: false })
          : undefined,
      ),
      open: (ref) => {
        const found = allOf(store, 'message').find(item => item.id === ref.id)
        if (found !== undefined && found.conv.trim() !== '') {
          openChannel(found.conv, { messageId: ref.id })
        }
      },
    }),
  ]

  return () => {
    for (const dispose of disposers) dispose()
  }
}
