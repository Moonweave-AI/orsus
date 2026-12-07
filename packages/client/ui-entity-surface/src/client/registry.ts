/**
 * Client-side polymorphic entity registry (`ctx.entityRegistry`) and navigation router (`ctx.entityRouter`).
 * Features microtask-coalesced batch hydration, reactive store subscription forwarding, and zero prop-drilling.
 * @module @moonweaveai/cantilune-client-ui-entity-surface/client/registry
 */

import type { ReactNode } from 'react'
import type { EntityStatusTone, EntitySurfaceRef } from '@moonweaveai/cantilune-client-ui-primitives'

/** Resolved client display state for one entity reference. */
export interface EntitySnapshot {
  readonly status: 'loading' | 'ready' | 'deleted' | 'missing'
  readonly kind: string
  readonly id: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly icon?: string | undefined
  readonly statusTone?: EntityStatusTone | undefined
  readonly excerpt?: string | undefined
  readonly data?: unknown
}

/** Search candidate surfaced by `[[` and `@` composer triggers. */
export interface EntitySearchCandidate {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string | undefined
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly icon?: string | undefined
}

/** Props passed to domain-registered custom Tier 1 / Tier 2 / Tier 3 renderers. */
export interface EntityRenderProps {
  readonly ref: EntitySurfaceRef
  readonly snapshot: EntitySnapshot
  readonly open: (mode?: 'peek' | 'main') => void
}

/** Domain adapter registered by any client plugin (release or experimental) on `ctx.entityRegistry`. */
export interface EntityAdapter {
  /** Entity kind served by this adapter (e.g. `task`, `doc`, `db`, `file`, `session`, `goal`, `person`). */
  readonly kind: string
  /** Optional synchronous hot read from a client store (eliminates flicker). */
  peek?(id: string, spaceId?: string): EntitySnapshot | undefined
  /** Optional asynchronous batch hydration coalesced per microtask. */
  fetchBatch?(ids: readonly string[], spaceId?: string): Promise<ReadonlyMap<string, EntitySnapshot>>
  /** Optional reactive store invalidation subscription. */
  subscribe?(listener: () => void): () => void
  /** Optional search hook for `[[` and `@` entity autocomplete. */
  search?(query: string, limit: number): readonly EntitySearchCandidate[] | Promise<readonly EntitySearchCandidate[]>
  /** Optional navigation opener (`peek` opens SidePeek; `main` switches to full panel). */
  open?(ref: EntitySurfaceRef, mode: 'peek' | 'main'): void
  /** Optional custom Tier 1 inline pill renderer. */
  renderChip?(props: EntityRenderProps): ReactNode
  /** Optional custom Tier 2 hover preview card renderer. */
  renderHover?(props: EntityRenderProps): ReactNode
  /** Optional custom Tier 3 standalone live embed card renderer. */
  renderEmbed?(props: EntityRenderProps): ReactNode
}

function cacheKey(kind: string, id: string, spaceId?: string): string {
  return `${kind}\0${spaceId ?? ''}\0${id}`
}

/**
 * Polymorphic entity hydration and presentation registry (`ctx.entityRegistry`).
 */
export class EntityRegistryService {
  private readonly adapters = new Map<string, EntityAdapter>()
  private readonly adapterUnsubs = new Map<string, () => void>()
  private readonly cache = new Map<string, EntitySnapshot>()
  private readonly pendingBatch = new Map<string, Set<string>>()
  private readonly inFlight = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private flushScheduled = false

  /**
   * Register one domain adapter for an entity kind. Returns a Cordis disposer.
   * @param adapter - entity adapter implementation.
   * @returns disposer unregistering the adapter and its store subscription.
   */
  register(adapter: EntityAdapter): () => void {
    const kind = adapter.kind.trim().toLowerCase()
    const normalized: EntityAdapter = { ...adapter, kind }
    this.adapterUnsubs.get(kind)?.()
    this.adapters.set(kind, normalized)
    if (normalized.subscribe !== undefined) {
      const unsub = normalized.subscribe(() => { this.invalidate(kind) })
      this.adapterUnsubs.set(kind, unsub)
    } else {
      this.adapterUnsubs.delete(kind)
    }
    this.invalidate(kind)
    return () => {
      if (this.adapters.get(kind) === normalized) {
        this.adapters.delete(kind)
        this.adapterUnsubs.get(kind)?.()
        this.adapterUnsubs.delete(kind)
        this.invalidate(kind)
      }
    }
  }

  /**
   * Look up the registered adapter for a kind.
   * @param kind - entity kind.
   * @returns registered adapter or undefined.
   */
  getAdapter(kind: string): EntityAdapter | undefined {
    return this.adapters.get(kind.trim().toLowerCase())
  }

  /**
   * List all registered entity kinds sorted alphabetically.
   * @returns registered kinds.
   */
  listKinds(): readonly string[] {
    return [...this.adapters.keys()].sort()
  }

  /**
   * Monotonic revision incremented on every adapter change or batch hydration completion.
   * @returns current monotonic revision number.
   */
  getVersion(): number {
    return this.version
  }

  /**
   * Subscribe to registry invalidation and hydration updates (for `useSyncExternalStore`).
   * @param listener - callback invoked when snapshots change.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Invalidate cached hydration entries for one kind (or all kinds) and notify listeners.
   * @param kind - optional kind to clear.
   */
  invalidate(kind?: string): void {
    if (kind === undefined) {
      this.cache.clear()
    } else {
      const prefix = `${kind.trim().toLowerCase()}\0`
      for (const key of this.cache.keys()) {
        if (key.startsWith(prefix)) this.cache.delete(key)
      }
    }
    this.bump()
  }

  /**
   * Synchronously read the current snapshot for one entity reference, scheduling a microtask-coalesced batch
   * hydration if the adapter supports `fetchBatch` and the entity is not yet cached.
   * @param ref - entity reference.
   * @returns live or loading snapshot.
   */
  readSnapshot(ref: EntitySurfaceRef): EntitySnapshot {
    const kind = ref.kind.trim().toLowerCase()
    const adapter = this.adapters.get(kind)
    const fallbackTitle = ref.label?.trim() || `${kind}:${ref.id.slice(0, 8)}`
    if (adapter === undefined) {
      return { status: 'missing', kind, id: ref.id, title: fallbackTitle, icon: kind }
    }
    const hot = adapter.peek?.(ref.id, ref.spaceId)
    if (hot !== undefined) return hot

    const key = cacheKey(kind, ref.id, ref.spaceId)
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached

    if (adapter.fetchBatch !== undefined) {
      this.queueHydration(kind, ref.id, ref.spaceId)
      return { status: 'loading', kind, id: ref.id, title: fallbackTitle, icon: kind }
    }
    return { status: 'missing', kind, id: ref.id, title: fallbackTitle, icon: kind }
  }

  /**
   * Query all registered adapters that expose `search()` for `[[` and `@` autocomplete candidates.
   * @param query - user-typed filter string.
   * @param limit - max total candidates across kinds.
   * @returns merged candidate list.
   */
  async search(query: string, limit: number = 24): Promise<readonly EntitySearchCandidate[]> {
    const perKind = Math.max(4, Math.ceil(limit / Math.max(1, this.adapters.size)))
    const results = await Promise.all(
      [...this.adapters.values()].map(async (adapter) => {
        if (adapter.search === undefined) return [] as readonly EntitySearchCandidate[]
        try {
          return await adapter.search(query, perKind)
        } catch (_searchErr: unknown) {
          // One failing adapter must not block search candidates from other domains.
          return [] as readonly EntitySearchCandidate[]
        }
      }),
    )
    return results.flat().slice(0, limit)
  }

  private queueHydration(kind: string, id: string, spaceId?: string): void {
    const key = cacheKey(kind, id, spaceId)
    if (this.inFlight.has(key)) return
    const groupKey = `${kind}\0${spaceId ?? ''}`
    let bucket = this.pendingBatch.get(groupKey)
    if (bucket === undefined) {
      bucket = new Set<string>()
      this.pendingBatch.set(groupKey, bucket)
    }
    bucket.add(id)
    if (!this.flushScheduled) {
      this.flushScheduled = true
      queueMicrotask(() => { void this.flushBatches() })
    }
  }

  private async flushBatches(): Promise<void> {
    this.flushScheduled = false
    const batches = [...this.pendingBatch.entries()]
    this.pendingBatch.clear()
    await Promise.all(batches.map(async ([groupKey, idSet]) => {
      const sep = groupKey.indexOf('\0')
      const kind = groupKey.slice(0, sep)
      const spaceId = groupKey.slice(sep + 1) || undefined
      const adapter = this.adapters.get(kind)
      if (adapter?.fetchBatch === undefined) return
      const ids = [...idSet]
      for (const id of ids) this.inFlight.add(cacheKey(kind, id, spaceId))
      try {
        const fetched = await adapter.fetchBatch(ids, spaceId)
        for (const id of ids) {
          const key = cacheKey(kind, id, spaceId)
          const snap = fetched.get(id)
          this.cache.set(key, snap ?? { status: 'missing', kind, id, title: `${kind}:${id.slice(0, 8)}`, icon: kind })
        }
      } catch (_batchErr: unknown) {
        for (const id of ids) {
          this.cache.set(cacheKey(kind, id, spaceId), { status: 'missing', kind, id, title: `${kind}:${id.slice(0, 8)}`, icon: kind })
        }
      } finally {
        for (const id of ids) this.inFlight.delete(cacheKey(kind, id, spaceId))
      }
    }))
    if (batches.length > 0) this.bump()
  }

  private bump(): void {
    this.version += 1
    for (const listener of this.listeners) listener()
  }
}

/**
 * Shell-wide entity opener router (`ctx.entityRouter`): routes any entity click to its registered opener
 * (defaulting to `'peek'` for plain clicks and `'main'` for Cmd/Ctrl+Click).
 */
export class EntityRouterService {
  private readonly openers = new Map<string, (ref: EntitySurfaceRef, mode: 'peek' | 'main') => void>()

  /** @param registry - companion entity registry. */
  constructor(private readonly registry: EntityRegistryService) {}

  /**
   * Register a dedicated opener for one entity kind.
   * @param kind - entity kind name.
   * @param opener - handler opening the entity in peek or main mode.
   * @returns disposer unregistering the opener.
   */
  registerOpener(kind: string, opener: (ref: EntitySurfaceRef, mode: 'peek' | 'main') => void): () => void {
    const normalized = kind.trim().toLowerCase()
    this.openers.set(normalized, opener)
    return () => {
      if (this.openers.get(normalized) === opener) this.openers.delete(normalized)
    }
  }

  /**
   * Open one entity in SidePeek (`'peek'`) or main panel (`'main'`).
   * @param ref - entity reference.
   * @param mode - opening mode (defaults to `'peek'`).
   */
  open(ref: EntitySurfaceRef, mode: 'peek' | 'main' = 'peek'): void {
    const kind = ref.kind.trim().toLowerCase()
    const opener = this.openers.get(kind)
    if (opener !== undefined) {
      opener(ref, mode)
      return
    }
    this.registry.getAdapter(kind)?.open?.(ref, mode)
  }
}
