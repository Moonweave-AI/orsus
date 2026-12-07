/** Unified logical data navigation and durable coordination over authoritative source adapters.
 * @module @moonweaveai/cantilune-data-tree
 */
import { createHash, randomUUID } from 'node:crypto'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { dataTreeDomainSpec } from './spec.ts'
export { dataReference } from './spec.ts'
import type { DataAccess, DataAdapter, DataBacklink, DataChangeEvent, DataChangeId, DataChangeLimits, DataChangeReceipt, DataChangeRequest, DataContent, DataFailure, DataListOptions, DataObject, DataPage, DataReadOptions, DataRef, DataReference, DataResult, DataSnapshot, DataSnapshotEntry, DataSnapshotId, DataSnapshotRequest, DataTarget, DataVersion } from './types.ts'

export type * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context { dataTree: DataTree }
}

/** Deployment bounds; omission uses the service schema's documented defaults. */
export interface Config {
  /** Maximum source bytes in one read; defaults to 1 MiB. */
  maxReadBytes?: number
  /** Maximum entries in one list/history/observation response; defaults to 100. */
  maxPageSize?: number
  /** Maximum members captured by one snapshot; defaults to 1000. */
  maxSnapshotEntries?: number
  /** Maximum serialized snapshot size, including metadata and retained bytes; defaults to 16 MiB. */
  maxSnapshotBytes?: number
  /** Maximum serialized non-snapshot response size; defaults to 2 MiB. */
  maxResultBytes?: number
}
interface ResolvedConfig {
  maxReadBytes: number
  maxPageSize: number
  maxSnapshotEntries: number
  maxSnapshotBytes: number
  maxResultBytes: number
}
interface Registration { adapter: DataAdapter; stop?: (() => void) | undefined }

const failure = (status: DataFailure['status'], message: string): DataFailure => ({ status, message })
const key = (target: DataTarget): string => JSON.stringify([target.sourceKind, target.scopeId, target.objectId])
const versionKey = (version: DataVersion): string => JSON.stringify([key(version.target), version.versionId])
const sameTarget = (left: DataTarget, right: DataTarget): boolean => key(left) === key(right)
const current = (target: DataTarget): DataReference => ({ target, selection: { mode: 'current' } })
const pinned = (object: DataObject): DataReference => ({ target: object.target, selection: { mode: 'pinned', versionId: object.version.versionId } })
const byteSize = (value: object): number => Buffer.byteLength(JSON.stringify(value))
const copy = <T>(value: T): T => structuredClone(value)

/** Durable source-neutral catalog, exact references, bounded snapshots, and individually receipted writes. */
export default class DataTree extends Service {
  static inject = ['storageDomain']
  static Config: z<Config, ResolvedConfig> = z.object({
    maxReadBytes: z.natural().min(1).default(1024 * 1024),
    maxPageSize: z.natural().min(1).default(100),
    maxSnapshotEntries: z.natural().min(1).default(1000),
    maxSnapshotBytes: z.natural().min(1).default(16 * 1024 * 1024),
    maxResultBytes: z.natural().min(1).default(2 * 1024 * 1024),
  })
  private readonly config: ResolvedConfig
  private domain?: Domain<typeof dataTreeDomainSpec>
  private readonly backlinkProviders = new Set<(access: DataAccess, target: DataTarget) => Promise<readonly DataBacklink[]>>()
  private readonly retentionRoots = new Set<(access: DataAccess) => Promise<readonly DataReference[]>>()
  private readonly adapters = new Map<string, Registration>()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly requests = new Map<string, Promise<DataResult<DataChangeReceipt>>>()
  private readonly mutationLocks = new Map<string, Promise<unknown>>()
  private eventTail: Promise<void> = Promise.resolve()
  private eventSequence = 0
  private closing = false
  private observationFailure = false

  /**
   * @param ctx - Context providing durable storage.
   * @param config - Deployment limits, resolved through Config before any request runs.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'dataTree')
    this.config = DataTree.Config(config)
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(dataTreeDomainSpec)
    this.domain = domain
    for (const [, event] of domain.table('events').entries()) this.eventSequence = Math.max(this.eventSequence, event.sequence)
    this.ctx.effect(() => async () => {
      this.closing = true
      for (const registration of this.adapters.values()) registration.stop?.()
      this.adapters.clear()
      await Promise.allSettled([...this.pending])
      await this.eventTail
      await domain.close()
    })
  }

  /**
   * Register one authoritative source kind. Duplicate kinds reject. The owner attaches the disposer to ctx.effect;
   * disposal removes the registration and waits for already admitted operations before releasing the provider.
   * @param adapter - Source provider whose permissions are checked on every call.
   * @returns asynchronous disposer for this exact registration.
   */
  register(adapter: DataAdapter): () => Promise<void> {
    if (this.closing) throw new Error('Data Tree is closing')
    if (this.adapters.has(adapter.sourceKind)) throw new Error(`Data Tree source '${adapter.sourceKind}' is already registered`)
    const registration: Registration = { adapter }
    this.adapters.set(adapter.sourceKind, registration)
    try {
      registration.stop = adapter.observe?.((observation) => {
        if (this.closing || this.adapters.get(adapter.sourceKind) !== registration) return
        this.queueObservation(observation.target, observation.kind)
      })
    } catch (error) {
      this.adapters.delete(adapter.sourceKind)
      throw error
    }
    for (const [, scope] of this.requireDomain().table('scopes').entries()) {
      if (scope.sourceKind === adapter.sourceKind) this.queueObservation(scope, 'rescan-required')
    }
    return async () => {
      if (this.adapters.get(adapter.sourceKind) !== registration) return
      this.adapters.delete(adapter.sourceKind)
      registration.stop?.()
      await Promise.allSettled([...this.pending])
    }
  }

  /**
   * Register durable task, candidate, acceptance, and other external fixed-reference roots. Providers enumerate only
   * currently authorized metadata; the service checks each returned target again before using or counting it.
   * @param provider - Current external retention roots for the trusted caller.
   * @returns disposer which removes this provider and drains admitted requests before releasing its dependencies.
   */
  registerRetentionRoots(provider: (access: DataAccess) => Promise<readonly DataReference[]>): () => Promise<void> {
    if (this.closing) throw new Error('Data Tree is closing')
    this.retentionRoots.add(provider)
    return async () => {
      this.retentionRoots.delete(provider)
      await Promise.allSettled([...this.pending])
    }
  }

  /**
   * Register a rebuildable authoritative reference projection. Query results are deduplicated with manually retained index
   * entries and reauthorized at both endpoints; providers cannot grant access by returning a record.
   * @param provider - Currently observed source references for one logical target.
   * @returns disposer that removes the provider and drains admitted queries before releasing source dependencies.
   */
  registerBacklinks(provider: (access: DataAccess, target: DataTarget) => Promise<readonly DataBacklink[]>): () => Promise<void> {
    if (this.closing) throw new Error('Data Tree is closing')
    this.backlinkProviders.add(provider)
    return async () => {
      this.backlinkProviders.delete(provider)
      await Promise.allSettled([...this.pending])
    }
  }

  /**
   * Resolve current or exact historical metadata. A fixed version is never replaced with current metadata.
   * @param access - Trusted, fresh caller permissions.
   * @param reference - Logical object and current or pinned selection.
   * @returns metadata or an explicit permission, source, identity, or version failure.
   */
  resolve(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>> {
    return this.run(async () => {
      const adapter = await this.authorized(access, reference.target, 'read')
      if ('status' in adapter) return adapter
      const selected = this.selectedReference(access, reference)
      if ('status' in selected) return selected
      const result = await adapter.stat(access, selected)
      if (result.status === 'resolved') await this.remember(result.value, selected.selection.mode === 'current')
      return this.bounded(result.status === 'resolved' ? { status: 'resolved', value: { ...result.value, sourceCapabilities: adapter.capabilities } } : result)
    })
  }

  /**
   * Find the identity of the object currently at a source path, so a path-addressed Host write can continue its history.
   * @param access - Trusted caller permissions covering the scope root and the located object.
   * @param scope - Scope root of a source that resolves paths.
   * @param path - Slash-separated path below that root, in the source's own spelling.
   * @returns current metadata of the located object, or a permission, source, or unsupported failure.
   */
  locate(access: DataAccess, scope: DataTarget, path: string): Promise<DataResult<DataObject>> {
    return this.run(async () => {
      const adapter = await this.authorized(access, scope, 'read')
      if ('status' in adapter) return adapter
      if (adapter.locate === undefined) return failure('unsupported', 'This data source does not resolve paths')
      const result = await adapter.locate(access, scope, path)
      if (result.status !== 'resolved') return result
      const permission = await this.authorized(access, result.value.target, 'read')
      if ('status' in permission) return permission
      await this.remember(result.value)
      return this.bounded({ status: 'resolved', value: { ...result.value, sourceCapabilities: adapter.capabilities } })
    })
  }

  /**
   * List one source container level; permissions are rechecked for every returned child.
   * @param access - Trusted caller permissions.
   * @param target - Container identity.
   * @param options - Finite page size and optional source cursor; omission starts at the first page.
   * @returns bounded metadata with truthful completeness and an opaque cursor.
   */
  query(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataObject>>> {
    return this.run(async () => {
      const invalid = this.listBounds(options)
      if (invalid) return invalid
      const adapter = await this.authorized(access, target, 'read')
      if ('status' in adapter) return adapter
      const result = await adapter.list(access, target, options)
      if (result.status !== 'resolved') return result
      const items: DataObject[] = []
      let clipped = false
      for (const item of result.value.items) {
        const permission = await this.authorized(access, item.target, 'read')
        if ('status' in permission) { clipped = true; continue }
        items.push({ ...item, sourceCapabilities: adapter.capabilities })
        await this.remember(item)
      }
      return this.bounded({ status: 'resolved', value: { ...result.value, items, sourceCapabilities: adapter.capabilities, completeness: clipped ? 'partial' : result.value.completeness } })
    })
  }

  /**
   * Read exact source bytes with finite offset and byte budget. Snapshot retention never bypasses current authorization.
   * @param access - Trusted caller permissions.
   * @param reference - Current or exact version selection.
   * @param options - Explicit byte offset and maximum bytes.
   * @returns bounded content or a typed failure; truncated source reads retain their total byte count.
   */
  read(access: DataAccess, reference: DataReference, options: DataReadOptions): Promise<DataResult<DataContent>> {
    return this.run(async () => {
      if (!Number.isSafeInteger(options.offset) || options.offset < 0 || !Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1 || options.maxBytes > this.config.maxReadBytes) return failure('invalid_request', 'Read offset or maxBytes exceeds the configured bounds')
      const adapter = await this.authorized(access, reference.target, 'read')
      if ('status' in adapter) return adapter
      const selected = this.selectedReference(access, reference)
      if ('status' in selected) return selected
      const result = await adapter.read(access, selected, options)
      if (result.status === 'resolved') await this.remember(result.value.object, selected.selection.mode === 'current')
      return this.bounded(result.status === 'resolved' ? { status: 'resolved', value: { ...result.value, object: { ...result.value.object, sourceCapabilities: adapter.capabilities } } } : result)
    })
  }

  /**
   * Retain one exact source version through its adapter without copying bytes into execution metadata.
   * Unsupported capture and exceeded source budgets remain explicit failures.
   * @param access - Current exact-version reader and source scopes.
   * @param reference - Pinned version actually observed by the caller.
   * @returns Retained source metadata, or a precise availability or capture failure.
   */
  retain(access: DataAccess, reference: DataReference): Promise<DataResult<DataObject>> {
    return this.run(async () => {
      if (reference.selection.mode !== 'pinned') return failure('invalid_request', 'Retention requires an exact pinned version')
      const adapter = await this.authorized(access, reference.target, 'read')
      if ('status' in adapter) return adapter
      if (adapter.retain === undefined) return failure('unsupported', 'This data source cannot retain exact historical bytes')
      const selected = this.selectedReference(access, reference)
      if ('status' in selected) return selected
      const result = await adapter.retain(access, selected, { maxBytes: this.config.maxSnapshotBytes })
      if (result.status !== 'resolved') return result
      if (result.value.version.versionId !== reference.selection.versionId
        || result.value.version.availability !== 'readable' || result.value.version.retention === 'observed') {
        return failure('version_unavailable', 'The source did not retain the exact observed version')
      }
      await this.remember(result.value, false)
      return result
    })
  }

  /**
   * Query source revisions without treating observed digests as retained content.
   * @param access - Trusted caller permissions.
   * @param target - Stable object identity.
   * @param options - Finite page size and optional cursor.
   * @returns available and metadata-only versions, or an explicit failure.
   */
  history(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataVersion>>> {
    return this.run(async () => {
      const invalid = this.listBounds(options)
      if (invalid) return invalid
      const adapter = await this.authorized(access, target, 'read')
      if ('status' in adapter) return adapter
      return this.bounded(await adapter.history(access, target, options))
    })
  }

  /**
   * Apply an ordered request with a durable intent before each source write. Reusing a request with different fields rejects.
   * Interrupted writes require adapter reconciliation; the coordinator never blindly replays an ambiguous operation.
   * @param access - Fresh trusted identity and scope permissions.
   * @param request - Stable request id and ordered source operations; partial completion remains durable.
   * @param limits - Request budget of a Host caller that bounded the content itself; omission uses the configured budget.
   * A receipt larger than the response budget omits content and object metadata.
   * @returns durable receipt or an admission failure. Receipt status describes actual source progress.
   */
  apply(access: DataAccess, request: DataChangeRequest, limits?: DataChangeLimits): Promise<DataResult<DataChangeReceipt>> {
    return this.run(async () => {
      if (request.operations.length === 0 || request.operations.length > this.config.maxPageSize || new Set(request.operations.map(item => item.operationId)).size !== request.operations.length) return failure('invalid_request', 'A change needs a bounded nonempty list of distinct operation ids')
      const maxRequestBytes = limits === undefined ? this.config.maxResultBytes / 2 : limits.maxRequestBytes
      if (byteSize(request) > maxRequestBytes) return failure('invalid_request', 'Change fields exceed the configured receipt budget; split the request')
      for (const operation of request.operations) {
        const permission = await this.authorized(access, operation.target, 'write')
        if ('status' in permission) return permission
        if (operation.destination) {
          const destinationPermission = await this.authorized(access, operation.destination, 'write')
          if ('status' in destinationPermission) return destinationPermission
        }
      }
      const receiptKey = JSON.stringify([access.actorId, request.requestId])
      const fingerprint = createHash('sha256').update(canonical(request)).digest('hex')
      const underway = this.requests.get(receiptKey)
      if (underway) {
        const result = await underway
        if (result.status === 'resolved' && result.value.fingerprint !== fingerprint) return failure('conflict', 'requestId already identifies different change fields')
        for (const operation of request.operations) {
          const permission = await this.authorized(access, operation.target, 'write')
          if ('status' in permission) return permission
        }
        return result
      }
      const task = this.applyLocked(access, copy(request), receiptKey, fingerprint)
      this.requests.set(receiptKey, task)
      try { return await task } finally { this.requests.delete(receiptKey) }
    })
  }

  /**
   * Capture a fixed bounded scope, optionally retaining exact bytes. Verified means the enumerated source revisions were
   * reread unchanged after capture; it does not promise a transaction across sources. Missing children and exceeded budgets
   * produce a partial snapshot. requireVerified returns a conflict when verification fails, without publishing a snapshot.
   * @param access - Trusted caller permissions used throughout capture.
   * @param request - Explicit roots and finite metadata/content budgets.
   * @returns a durable snapshot whose coverage, consistency, and recoverability are independent facts.
   */
  snapshot(access: DataAccess, request: DataSnapshotRequest): Promise<DataResult<DataSnapshot>> {
    return this.run(() => this.capture(access, request))
  }

  /**
   * Read retained snapshot metadata and bytes after reauthorizing every member and root. Unauthorized members are removed
   * and completeness is downgraded; a revoked root refuses the entire read.
   * @param access - Current trusted caller permissions.
   * @param snapshotId - Durable capture identity.
   * @returns the currently authorized snapshot view or an explicit failure.
   */
  getSnapshot(access: DataAccess, snapshotId: DataSnapshotId): Promise<DataResult<DataSnapshot>> {
    return this.run(async () => {
      const stored = this.requireDomain().table('snapshots').get(snapshotId)
      if (!stored) return failure('not_found', 'Snapshot does not exist')
      for (const target of stored.roots) {
        const permission = await this.authorized(access, target, 'read')
        if ('status' in permission) return permission
      }
      const entries: DataSnapshotEntry[] = []
      for (const entry of stored.entries) {
        const permission = await this.authorized(access, entry.reference.target, 'read')
        if (!('status' in permission)) entries.push(copy(entry))
      }
      const clipped = entries.length !== stored.entries.length
      return { status: 'resolved', value: { ...copy(stored), entries, coverage: clipped ? 'partial' : stored.coverage, recoverability: clipped ? 'partial' : stored.recoverability } }
    })
  }

  /**
   * Observe durable invalidations after a sequence; watch notifications require source re-reading before deletion claims.
   * @param access - Current trusted caller permissions.
   * @param target - Scope root; events for its exact scope are filtered by object permissions.
   * @param options - Exclusive sequence and finite page size.
   * @returns permission-filtered events and a next sequence cursor when more events remain.
   */
  observe(access: DataAccess, target: DataTarget,
    options: { readonly after: number; readonly limit: number }): Promise<DataResult<DataPage<DataChangeEvent>>> {
    return this.run(async () => {
      const invalid = this.listBounds(options)
      if (invalid || !Number.isSafeInteger(options.after) || options.after < 0) return invalid ?? failure('invalid_request', 'Observation cursor must be a nonnegative integer')
      const permission = await this.authorized(access, target, 'read')
      if ('status' in permission) return permission
      await this.eventTail
      if (this.observationFailure) return failure('source_unavailable', 'Observation persistence failed; rescan the source before relying on its cursor')
      const items: DataChangeEvent[] = []
      let nextCursor: string | undefined
      let rescanRequired = !permission.capabilities.watch
      for (const [, event] of this.requireDomain().table('events').entries()) {
        if (event.sequence <= options.after || event.target.sourceKind !== target.sourceKind
          || event.target.scopeId !== target.scopeId) continue
        if (event.kind === 'rescan-required') rescanRequired = true
        if ('status' in await this.authorized(access, event.target, 'read')) continue
        if (items.length >= options.limit) { nextCursor = String(items[items.length - 1]?.sequence); break }
        items.push(copy(event))
      }
      return this.bounded({ status: 'resolved', value: { items, ...(nextCursor === undefined ? {} : { nextCursor }), revision: String(this.eventSequence), completeness: rescanRequired ? 'partial' : 'complete', sourceCapabilities: permission.capabilities, rescanRequired } })
    })
  }

  /**
   * Resolve a named pointer after checking its current target permissions.
   * @param access - Current trusted permissions.
   * @param refId - Durable named pointer id.
   * @returns the authorized pointer or an explicit miss/denial.
   */
  getRef(access: DataAccess, refId: string): Promise<DataResult<DataRef>> {
    return this.run(async () => {
      const ref = this.requireDomain().table('refs').get(refId)
      if (!ref) return failure('not_found', 'Named reference does not exist')
      const permission = await this.authorizeRef(access, ref, 'read')
      return permission ?? { status: 'resolved', value: copy(ref) }
    })
  }

  /**
   * Create or replace a named pointer using an exact revision. Accepted pointers identify evidence and never complete a task.
   * @param access - Current trusted permissions; write permission on all referenced roots is required.
   * @param input - Exactly one reference or snapshot target with its pointer metadata.
   * @param expectedRevision - Zero for creation, otherwise the currently observed pointer revision.
   * @returns durable pointer or a conflict; existing state remains unchanged on rejection.
   */
  updateRef(access: DataAccess, input: Omit<DataRef, 'revision' | 'updatedAt' | 'updatedBy'>, expectedRevision: number): Promise<DataResult<DataRef>> {
    return this.run(() => this.lock(`ref:${input.refId}`, async () => {
      if ((input.reference === undefined) === (input.snapshotId === undefined)) return failure('invalid_request', 'A named reference needs exactly one object or snapshot target')
      const table = this.requireDomain().table('refs')
      const previous = table.get(input.refId)
      if (previous) {
        const permission = await this.authorizeRef(access, previous, 'write')
        if (permission) return permission
      }
      const permission = await this.authorizeRef(access, input, 'write')
      if (permission) return permission
      if ((previous?.revision ?? 0) !== expectedRevision) return failure('conflict', 'Named reference revision changed; reload before updating')
      const ref: DataRef = { ...copy(input), revision: expectedRevision + 1, updatedAt: Date.now(), updatedBy: access.actorId }
      if (byteSize({ status: 'resolved', value: ref }) > this.config.maxResultBytes) return failure('invalid_request', 'Named reference exceeds the configured response budget')
      await table.put(input.refId, ref)
      return { status: 'resolved', value: copy(ref) }
    }))
  }

  /**
   * Add or replace a rebuildable backlink after checking current read permissions on both endpoints and write permission
   * on the owning source. The index does not confer access or pin a dynamic target.
   * @param access - Trusted caller permissions.
   * @param backlink - Stable index record and its reference endpoints.
   * @returns the durable index entry or a permission failure.
   */
  putBacklink(access: DataAccess, backlink: DataBacklink): Promise<DataResult<DataBacklink>> {
    return this.run(async () => {
      for (const [target, action] of [[backlink.source.target, 'write'], [backlink.target.target, 'read']] as const) {
        const permission = await this.authorized(access, target, action)
        if ('status' in permission) return permission
      }
      const old = this.requireDomain().table('backlinks').get(backlink.linkId)
      if (old && 'status' in await this.authorized(access, old.source.target, 'write')) return failure('forbidden', 'Existing backlink owner is not writable')
      if (byteSize({ status: 'resolved', value: backlink }) > this.config.maxResultBytes) return failure('invalid_request', 'Backlink exceeds the configured response budget')
      await this.requireDomain().table('backlinks').put(backlink.linkId, copy(backlink))
      return { status: 'resolved', value: copy(backlink) }
    })
  }

  /**
   * Query the currently authorized part of the rebuildable backlink index.
   * @param access - Current trusted permissions for the target and each source.
   * @param target - Exact logical target identity.
   * @param options - Finite page size and optional numeric index cursor.
   * @returns visible backlinks and an explicit observed index state; absence never establishes no references exist.
   */
  backlinks(access: DataAccess, target: DataTarget, options: DataListOptions): Promise<DataResult<DataPage<DataBacklink> & { readonly indexState: 'observed' }>> {
    return this.run(async () => {
      const invalid = this.listBounds(options)
      if (invalid) return invalid
      const permission = await this.authorized(access, target, 'read')
      if ('status' in permission) return permission
      const visible: DataBacklink[] = []
      const observed = new Map(this.requireDomain().table('backlinks').entries())
      for (const provider of this.backlinkProviders) {
        for (const backlink of await provider(access, target)) observed.set(backlink.linkId, backlink)
      }
      for (const link of observed.values()) {
        if (!sameTarget(link.target.target, target)) continue
        if ('status' in await this.authorized(access, link.source.target, 'read')) continue
        if ('status' in await this.authorized(access, link.target.target, 'read')) continue
        visible.push(copy(link))
      }
      const offset = options.cursor === undefined ? 0 : Number(options.cursor)
      if (!Number.isSafeInteger(offset) || offset < 0) return failure('invalid_request', 'Backlink cursor is invalid')
      const end = offset + options.limit
      return this.bounded({ status: 'resolved', value: { items: visible.slice(offset, end), ...(end < visible.length ? { nextCursor: String(end) } : {}), completeness: 'partial', indexState: 'observed' } })
    })
  }

  /**
   * Plan unreferenced catalog versions for review. Every snapshot, pinned backlink, named reference, and recent observation
   * protects its versions. Registered external roots protect task inputs and candidate/accepted evidence. Source-owned
   * and retained content remain protected unconditionally; only obsolete metadata-only observations are candidates.
   * This method deletes neither retained bytes nor user files.
   * @param access - Trusted permissions, rechecked for every candidate.
   * @param options - Minimum retention timestamp and bounded result limit.
   * @returns permission-filtered candidates and protected version count; no purge side effects occur.
   */
  retentionPlan(access: DataAccess, options: { readonly before: number; readonly limit: number }):
  Promise<DataResult<{ readonly candidates: readonly DataVersion[]; readonly protectedCount: number }>> {
    return this.run(async () => {
      const invalid = this.listBounds(options)
      if (invalid || !Number.isFinite(options.before)) return invalid ?? failure('invalid_request', 'Retention cutoff must be finite')
      const protectedVersions = new Set<string>()
      const protect = (reference: DataReference): void => {
        if (reference.selection.mode === 'pinned') protectedVersions.add(JSON.stringify([key(reference.target), reference.selection.versionId]))
      }
      const domain = this.requireDomain()
      for (const provider of this.retentionRoots) {
        for (const reference of await provider(access)) {
          if (!('status' in await this.authorized(access, reference.target, 'read'))) protect(reference)
        }
      }
      for (const [, snapshot] of domain.table('snapshots').entries()) for (const entry of snapshot.entries) protect(entry.reference)
      for (const [, ref] of domain.table('refs').entries()) if (ref.reference) protect(ref.reference)
      for (const [, backlink] of domain.table('backlinks').entries()) { protect(backlink.source); protect(backlink.target) }
      for (const [, object] of domain.table('objects').entries()) protectedVersions.add(versionKey(object.version))
      const candidates: DataVersion[] = []
      let protectedCount = 0
      for (const [, version] of domain.table('versions').entries()) {
        if ('status' in await this.authorized(access, version.target, 'read')) continue
        if (version.retention !== 'observed' || protectedVersions.has(versionKey(version)) || version.createdAt >= options.before) { protectedCount++; continue }
        const adapter = await this.authorized(access, version.target, 'read')
        if ('status' in adapter) continue
        const live = await adapter.stat(access, current(version.target))
        if (live.status !== 'resolved' || live.value.version.versionId === version.versionId) { protectedCount++; continue }
        if (candidates.length < options.limit) candidates.push(copy(version))
      }
      return this.bounded({ status: 'resolved', value: { candidates, protectedCount } })
    })
  }

  private async authorized(access: DataAccess, target: DataTarget, action: 'read' | 'write'): Promise<DataAdapter | DataFailure> {
    if (!access.scopes.some(scope => scope.sourceKind === target.sourceKind && scope.scopeId === target.scopeId)) return failure('forbidden', 'Source scope is outside the caller working set')
    if (access.workingSet && !access.workingSet.some(entry => sameTarget(entry, target))) return failure('forbidden', 'Object is outside the caller working set')
    try { access.authorizeSync?.(target, action) } catch (_error) {
      return failure('forbidden', 'Current Host authorization denied the operation')
    }
    if (access.authorize && !await access.authorize(target, action)) return failure('forbidden', 'Current Host authorization denied the operation')
    const adapter = this.adapters.get(target.sourceKind)?.adapter
    if (!adapter) return failure('source_unavailable', 'Authoritative data source is not registered')
    if (!await adapter.authorize(access, target, action)) return failure('forbidden', 'Current source authorization denied the operation')
    const scopes = this.requireDomain().table('scopes')
    const scopeKey = JSON.stringify([target.sourceKind, target.scopeId])
    if (scopes.get(scopeKey) === undefined) await scopes.put(scopeKey, copy(target))
    return adapter
  }

  private async applyLocked(access: DataAccess, request: DataChangeRequest, receiptKey: string,
    fingerprint: string): Promise<DataResult<DataChangeReceipt>> {
    for (const operation of request.operations) {
      const permission = await this.authorized(access, operation.target, 'write')
      if ('status' in permission) return permission
      if (!permission.apply) return failure('unsupported', 'Source does not support writes')
      if (operation.destination) {
        const destinationPermission = await this.authorized(access, operation.destination, 'write')
        if ('status' in destinationPermission) return destinationPermission
        if (operation.destination.sourceKind !== operation.target.sourceKind || operation.destination.scopeId !== operation.target.scopeId) return failure('unsupported', 'Cross-source moves require explicit import and export operations')
      }
    }
    const table = this.requireDomain().table('receipts')
    let receipt = table.get(receiptKey)
    if (receipt && receipt.fingerprint !== fingerprint) return failure('conflict', 'requestId already identifies different change fields')
    if (receipt && ['complete', 'partial', 'failed'].includes(receipt.status)) return this.receiptResponse(receipt)
    if (!receipt) {
      receipt = { changeId: brandString<DataChangeId>(randomUUID()), request, actorId: access.actorId, ...(access.sessionId === undefined ? {} : { sessionId: access.sessionId }), ...(access.runId === undefined ? {} : { runId: access.runId }), fingerprint, status: 'prepared', operations: [], createdAt: Date.now(), updatedAt: Date.now() }
      await table.put(receiptKey, receipt)
    }
    let state: DataChangeReceipt = receipt
    for (const [index, operation] of request.operations.entries()) {
      const previous = state.operations[index]
      if (previous?.status === 'complete') continue
      if (previous?.status === 'failed') break
      const objectLock = key(operation.target)
      state = await this.lock(objectLock, async (): Promise<DataChangeReceipt> => {
        const adapter = await this.authorized(access, operation.target, 'write')
        if ('status' in adapter) {
          const next: DataChangeReceipt = { ...state, status: index === 0 ? 'failed' : 'partial', operations: [...state.operations.slice(0, index), { operationId: operation.operationId, status: 'failed', failure: adapter }], updatedAt: Date.now() }
          await table.put(receiptKey, next)
          return next
        }
        const ambiguous = previous?.status === 'unknown_outcome'
        const sourceRequestId = JSON.stringify([access.actorId, request.requestId, operation.operationId])
        let execute: () => Promise<import('./types.ts').DataOperationReceipt>
        if (ambiguous) {
          const reconcile = adapter.reconcile?.bind(adapter)
          if (reconcile === undefined) return { ...state, status: 'unknown_outcome' }
          execute = () => reconcile(access, operation, sourceRequestId)
        } else {
          const apply = adapter.apply?.bind(adapter)
          if (apply === undefined) return { ...state, status: 'failed' }
          execute = () => apply(access, operation, sourceRequestId)
        }
        const marker: DataChangeReceipt = { ...state, status: 'source_write_started', operations: [...state.operations.slice(0, index), { operationId: operation.operationId, status: 'unknown_outcome', failure: failure('unknown_outcome', 'Source write started; reconcile before retrying') }], updatedAt: Date.now() }
        await table.put(receiptKey, marker)
        let result
        try {
          result = await execute()
        } catch (error) {
          result = { operationId: operation.operationId, status: 'unknown_outcome' as const, failure: failure('unknown_outcome', `Source write outcome requires reconciliation: ${String(error)}`) }
        }
        if (result.object) {
          await this.remember(result.object)
          result = { ...result, resultReference: pinned(result.object) }
        }
        const status = result.status === 'complete' ? 'prepared' : result.status === 'unknown_outcome' ? 'unknown_outcome' : index === 0 ? 'failed' : 'partial'
        const next: DataChangeReceipt = { ...marker, status, operations: [...marker.operations.slice(0, index), result],
          updatedAt: Date.now() }
        await table.put(receiptKey, next)
        if (result.status === 'complete') {
          try { await this.recordEvent(operation.target, 'changed') } catch (error) {
            this.observationFailure = true
            this.ctx.logger.error(`Data Tree source write completed, but its observation could not be persisted; rescan before trusting change cursors: ${String(error)}`)
          }
        }
        return next
      }).catch((error: unknown) => {
        const durable = table.get(receiptKey)
        if (durable === undefined) throw error
        this.ctx.logger.error(`Data Tree change metadata could not be committed; inspect and reconcile request '${request.requestId}' before another change: ${String(error)}`)
        return { ...copy(durable), status: 'unknown_outcome' as const }
      })
      if (state.status !== 'prepared') break
    }
    if (state.operations.length === request.operations.length && state.operations.every(item => item.status === 'complete')) {
      state = { ...state, status: 'complete', updatedAt: Date.now() }
      try { await table.put(receiptKey, state) } catch (error) {
        this.ctx.logger.error(`Data Tree source operations completed, but receipt finalization requires reconciliation: ${String(error)}`)
        return this.receiptResponse({ ...state, status: 'unknown_outcome' })
      }
    }
    return this.receiptResponse(state)
  }

  private async capture(access: DataAccess, request: DataSnapshotRequest): Promise<DataResult<DataSnapshot>> {
    if (request.roots.length === 0 || !Number.isSafeInteger(request.maxEntries) || request.maxEntries < 1 || request.maxEntries > this.config.maxSnapshotEntries || !Number.isSafeInteger(request.maxBytes) || request.maxBytes < 1 || request.maxBytes > this.config.maxSnapshotBytes) return failure('invalid_request', 'Snapshot roots and finite budgets must satisfy configured limits')
    const createdAt = Date.now()
    const entries: DataSnapshotEntry[] = []
    const queue = [...request.roots]
    const visited = new Set<string>()
    const directoryRevisions = new Map<string, string>()
    let complete = true
    let stable = true
    let retainedCount = 0
    let enumerationPages = 0
    const snapshotId = brandString<DataSnapshotId>(randomUUID())
    const view = (): DataSnapshot => ({ snapshotId, actorId: access.actorId, roots: copy(request.roots), entries: copy(entries), coverage: complete ? 'complete' : 'partial', consistency: stable ? 'verified' : 'observed', recoverability: retainedCount === entries.filter(item => item.object?.kind !== 'container' && item.object?.kind !== 'database').length && complete && request.retainContent ? 'complete' : retainedCount > 0 ? 'partial' : 'metadata-only', createdAt, completedAt: Date.now() })
    for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
      if (entries.length >= request.maxEntries) { complete = false; break }
      if (visited.has(key(target))) continue
      visited.add(key(target))
      const adapter = await this.authorized(access, target, 'read')
      if ('status' in adapter) {
        entries.push({ reference: current(target), failure: adapter }); complete = false; stable = false
        continue
      }
      const resolved = await adapter.stat(access, current(target))
      if (resolved.status !== 'resolved') { entries.push({ reference: current(target), failure: resolved }); complete = false; stable = false; continue }
      let object = resolved.value
      const metadataEntry: DataSnapshotEntry = { reference: pinned(object), object }
      if (byteSize({ ...view(), entries: [...entries, metadataEntry] }) > request.maxBytes) { complete = false; break }
      const remainingContentBytes = Math.floor((request.maxBytes - byteSize({ ...view(), entries: [...entries, metadataEntry] })) * 3 / 4)
      if (request.retainContent && object.version.byteLength !== undefined && object.version.byteLength > remainingContentBytes && object.kind !== 'container' && object.kind !== 'database') {
        entries.push({ ...metadataEntry, failure: failure('invalid_request', 'Exact content exceeds the remaining snapshot budget') })
        complete = false
        continue
      }
      if (request.retainContent && object.version.byteLength !== undefined && adapter.retain && object.kind !== 'container' && object.kind !== 'database') {
        const retention = await adapter.retain(access, pinned(object), { maxBytes: remainingContentBytes })
        if (retention.status === 'resolved') object = retention.value
        else { entries.push({ reference: pinned(object), object, failure: retention }); complete = false; stable = false; continue }
      }
      const entry: DataSnapshotEntry = { reference: pinned(object), object }
      if (request.retainContent && object.kind !== 'container' && object.kind !== 'database') {
        const content = await this.captureContent(adapter, access, entry.reference, request.maxBytes - byteSize(view()))
        if (content.status === 'resolved') {
          entries.push({ ...entry, content: content.value }); retainedCount++
        } else { entries.push({ ...entry, failure: content }); complete = false }
      } else entries.push(entry)
      await this.remember(object, false)
      if (byteSize(view()) > request.maxBytes) { entries.pop(); complete = false; break }
      if (object.kind === 'container' || object.kind === 'database' || object.canHaveChildren === true) {
        let cursor: string | undefined
        const cursors = new Set<string>()
        do {
          if (enumerationPages >= request.maxEntries) { complete = false; break }
          enumerationPages++
          const children = await adapter.list(access, target, { limit: Math.min(this.config.maxPageSize, request.maxEntries),
            ...(cursor === undefined ? {} : { cursor }) })
          if (children.status !== 'resolved') { complete = false; stable = false; break }
          if (children.value.completeness === 'partial') complete = false
          if (children.value.revision === undefined) stable = false
          else {
            const old = directoryRevisions.get(key(target))
            if (old !== undefined && old !== children.value.revision) stable = false
            directoryRevisions.set(key(target), children.value.revision)
          }
          for (const child of children.value.items) {
            if (queue.length + entries.length >= request.maxEntries) { complete = false; break }
            queue.push(child.target)
          }
          cursor = children.value.nextCursor
          if (cursor !== undefined && cursors.has(cursor)) { complete = false; stable = false; break }
          if (cursor !== undefined) cursors.add(cursor)
        } while (cursor !== undefined && queue.length + entries.length < request.maxEntries)
        if (cursor !== undefined) complete = false
      }
    }
    for (const entry of entries) {
      if (!entry.object) continue
      const adapter = await this.authorized(access, entry.reference.target, 'read')
      if ('status' in adapter) { stable = false; complete = false; continue }
      const now = await adapter.stat(access, current(entry.reference.target))
      if (now.status !== 'resolved' || now.value.version.versionId !== entry.object.version.versionId || now.value.stateRevision !== entry.object.stateRevision || now.value.name !== entry.object.name || now.value.path !== entry.object.path || now.value.deleted !== entry.object.deleted || canonical(now.value.parent) !== canonical(entry.object.parent)) stable = false
      const revision = directoryRevisions.get(key(entry.reference.target))
      if (revision !== undefined) {
        const listing = await adapter.list(access, entry.reference.target, { limit: 1 })
        if (listing.status !== 'resolved' || listing.value.revision !== revision) stable = false
      }
    }
    for (const root of request.roots) {
      const permission = await this.authorized(access, root, 'read')
      if ('status' in permission) return permission
    }
    for (const [index, entry] of [...entries.entries()].reverse()) {
      if ('status' in await this.authorized(access, entry.reference.target, 'read')) {
        if (entry.content) retainedCount--
        entries.splice(index, 1)
        complete = false
        stable = false
      }
    }
    if (!stable) complete = false
    if (request.requireVerified && !stable) return failure('conflict', 'Snapshot sources changed or could not be verified; repeat capture after reconciling the sources')
    const snapshot = view()
    if (byteSize(snapshot) > request.maxBytes) return failure('invalid_request', 'Snapshot metadata exceeds maxBytes; increase the budget or narrow the roots')
    await this.requireDomain().table('snapshots').put(snapshotId, snapshot)
    return { status: 'resolved', value: copy(snapshot) }
  }

  private selectedReference(access: DataAccess, reference: DataReference): DataReference | DataFailure {
    const selected = access.selectVersion?.(reference.target,
      reference.selection.mode === 'pinned' ? reference.selection.versionId : undefined)
    if (selected !== undefined && reference.selection.mode === 'pinned' && selected !== reference.selection.versionId) {
      return failure('forbidden', 'The explicitly requested version is outside the delegated exact evidence')
    }
    return selected === undefined ? reference : { ...reference, selection: { mode: 'pinned', versionId: selected } }
  }

  private async captureContent(adapter: DataAdapter, access: DataAccess, reference: DataReference,
    maxBytes: number): Promise<DataResult<DataContent>> {
    if (maxBytes < 1) return failure('invalid_request', 'Snapshot content budget is exhausted')
    let offset = 0
    const chunks: Buffer[] = []
    let last: DataContent | undefined
    do {
      const result = await adapter.read(access, reference, { offset, maxBytes: Math.min(this.config.maxReadBytes, maxBytes - offset) })
      if (result.status !== 'resolved') return result
      const content = result.value
      const buffer = Buffer.from(content.content, content.encoding === 'base64' ? 'base64' : 'utf8')
      if (buffer.length === 0 && content.truncated) return failure('source_unavailable', 'Source returned no progress while capturing content')
      chunks.push(buffer)
      offset += buffer.length
      last = content
      if (offset > maxBytes || content.totalBytes > maxBytes) return failure('invalid_request', 'Exact content exceeds the remaining snapshot budget')
    } while (last.truncated && offset < maxBytes)
    if (last.truncated) return failure('invalid_request', 'Exact content exceeds the remaining snapshot budget')
    return { status: 'resolved', value: { ...last, content: Buffer.concat(chunks).toString('base64'), encoding: 'base64', offset: 0, truncated: false } }
  }

  private async authorizeRef(access: DataAccess, ref: Pick<DataRef, 'reference' | 'snapshotId'>, action: 'read' | 'write'): Promise<DataFailure | undefined> {
    const targets: DataTarget[] = []
    if (ref.reference) targets.push(ref.reference.target)
    if (ref.snapshotId) {
      const snapshot = this.requireDomain().table('snapshots').get(ref.snapshotId)
      if (!snapshot) return failure('not_found', 'Named snapshot target does not exist')
      targets.push(...snapshot.roots, ...snapshot.entries.map(entry => entry.reference.target))
    }
    for (const target of targets) {
      const permission = await this.authorized(access, target, action)
      if ('status' in permission) return permission
    }
    return undefined
  }

  private async remember(object: DataObject, currentObservation = true): Promise<void> {
    const domain = this.requireDomain()
    const old = domain.table('versions').get(versionKey(object.version))
    if (old && old.digest !== undefined && object.version.digest !== undefined && old.digest !== object.version.digest) throw new Error('Source reused an immutable version id for different bytes')
    if (old === undefined || canonical(old) !== canonical(object.version)) await domain.table('versions').put(versionKey(object.version), copy(object.version))
    const previousObject = domain.table('objects').get(key(object.target))
    if (currentObservation && (previousObject === undefined || canonical(previousObject) !== canonical(object))) await domain.table('objects').put(key(object.target), copy(object))
  }

  private queueObservation(target: DataTarget, kind: DataChangeEvent['kind']): void {
    const task = this.recordEvent(target, kind)
    this.pending.add(task)
    void task.catch((error: unknown) => {
      this.ctx.logger.error(`Data Tree observation could not be persisted; change observation requires source reconciliation: ${String(error)}`)
    }).finally(() => this.pending.delete(task))
  }

  private recordEvent(target: DataTarget, kind: DataChangeEvent['kind']): Promise<void> {
    const task = this.eventTail.then(async () => {
      const sequence = this.eventSequence + 1
      await this.requireDomain().table('events').put(String(sequence), { sequence, target: copy(target), kind, at: Date.now() })
      this.eventSequence = sequence
    })
    this.eventTail = task.catch(() => { this.observationFailure = true })
    return task
  }

  private receiptResponse(receipt: DataChangeReceipt): DataResult<DataChangeReceipt> {
    const full: DataResult<DataChangeReceipt> = { status: 'resolved', value: copy(receipt) }
    if (byteSize(full) <= this.config.maxResultBytes) return full
    const compact: DataChangeReceipt = { ...copy(receipt), request: { ...receipt.request,
      operations: receipt.request.operations.map(({ content: _content, ...operation }) => operation) },
    operations: receipt.operations.map(({ object: _object, ...operation }) => operation) }
    return this.bounded({ status: 'resolved', value: compact })
  }

  private bounded<T>(result: DataResult<T>): DataResult<T> {
    return byteSize(result) > this.config.maxResultBytes ? failure('invalid_request', 'Result metadata exceeds the configured response budget; narrow the request') : copy(result)
  }

  private listBounds(options: DataListOptions): DataFailure | undefined {
    return !Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > this.config.maxPageSize ? failure('invalid_request', 'Page limit exceeds the configured bounds') : undefined
  }

  private requireDomain(): Domain<typeof dataTreeDomainSpec> {
    if (!this.domain) throw new Error('Data Tree is not initialized')
    return this.domain
  }

  private run<T>(operation: () => Promise<DataResult<T>>): Promise<DataResult<T>> {
    if (this.closing) return Promise.resolve(failure('source_unavailable', 'Data Tree is closing'))
    const result = operation()
    this.pending.add(result)
    void result.then(() => this.pending.delete(result), () => this.pending.delete(result))
    return result
  }

  private async lock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationLocks.get(id)
    const task = (previous === undefined ? Promise.resolve() : previous.catch(() => {})).then(operation)
    this.mutationLocks.set(id, task)
    try { return await task } finally { if (this.mutationLocks.get(id) === task) this.mutationLocks.delete(id) }
  }
}

function canonical(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  return `{${Object.keys(value).sort().map(name => `${JSON.stringify(name)}:${canonical(Reflect.get(value, name))}`).join(',')}}`
}
