/** Authoritative page revisions and hierarchy projected into the unified data service. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { DataAdapter, DataAccess, DataBacklink, DataTarget, DataReference, DataObject, DataVersion, DataResult, DataOperationReceipt } from '@moonweaveai/cantilune-data-tree'
import SpaceRegistry, { SpaceStateError, SpaceRevisionConflictError, pageMutationRevision } from '@moonweaveai/cantilune-space'

type Page = NonNullable<ReturnType<SpaceRegistry['getPage']>>
type Revision = NonNullable<ReturnType<SpaceRegistry['resolveReadableRevision']>>
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const failure = (status: 'forbidden' | 'not_found' | 'version_unavailable' | 'unsupported' | 'conflict' | 'invalid_request', message: string) => ({ status, message })
const target = (spaceId: string, objectId: string): DataTarget => ({ sourceKind: 'space', scopeId: spaceId, objectId })
const reference = (value: DataTarget): DataReference => ({ target: value, selection: { mode: 'current' } })
const pageState = (page: Page) => digest(JSON.stringify(page))

/**
 * Project current page trees and immutable body revisions without copying the space ledger.
 * @param ctx - Source events and authoritative page permissions.
 * @returns registration owned by the data-sources plugin.
 */
export function spaceAdapter(ctx: Context): DataAdapter {
  const registry = ctx.spaceRegistry
  function assert(access: DataAccess, value: DataTarget, action: 'read' | 'write'): void {
    access.authorizeSync?.(value, action)
    if (value.sourceKind !== 'space' || !registry.visibleSpaces(access.actorId).some(space => space.id === value.scopeId)) {
      throw new SpaceStateError('page/forbidden', 'The space is not accessible')
    }
    if (value.objectId === 'root') {
      if (action === 'write' && access.workSetId !== undefined) throw new SpaceStateError('page/forbidden', 'Select a delegated parent page for creation')
      return
    }
    const page = registry.getPage(value.objectId)
    if (page?.spaceId !== value.scopeId) throw new SpaceStateError('page/forbidden', 'The page is outside this space')
    if (access.workSetId !== undefined) registry.assertWorkSetPage(access.workSetId, page.id, action)
    const readable = action === 'read' ? registry.resolveReadableRevision(page.id, access.actorId) : undefined
    if (action === 'read' && readable === undefined) throw new SpaceStateError('page/forbidden', 'No page revision is currently readable')
    registry.assertPageAction(page.id, access.actorId, action, readable?.id)
  }
  function requirePage(id: string): Page {
    const page = registry.getPage(id)
    if (page === undefined) throw new SpaceStateError('page/not-found', 'The page is unavailable')
    return page
  }
  function revisionFor(access: DataAccess, value: DataTarget, preferred?: string): Revision | undefined {
    if (access.selectVersion !== undefined) {
      const selected = access.selectVersion(value, preferred)
      if (selected === undefined || preferred !== undefined && selected !== preferred) return undefined
      return registry.resolveReadableRevision(value.objectId, access.actorId, selected)
    }
    return access.workSetId === undefined
      ? registry.resolveReadableRevision(value.objectId, access.actorId, preferred)
      : registry.resolveWorkSetRevision(access.workSetId, value.objectId, preferred)
  }
  function version(page: Page, revision: Revision): DataVersion {
    return { target: target(page.spaceId, page.id), versionId: revision.id, createdAt: Date.parse(revision.createdAt),
      availability: revision.text !== null || (revision.blobId !== null && registry.getBlob(revision.blobId) !== undefined) ? 'readable' : 'metadata-only', retention: 'source',
      ...(revision.digest === null ? {} : { digest: revision.digest }),
      ...(revision.byteSize !== null ? { byteLength: revision.byteSize }
        : revision.text === null ? {} : { byteLength: Buffer.byteLength(revision.text) }),
      ...(revision.predecessorId === null ? {} : { parentVersionId: revision.predecessorId }) }
  }
  function object(page: Page, revision: Revision): DataObject {
    return { target: target(page.spaceId, page.id), name: page.title,
      kind: page.organizationRole === 'database' ? 'database' : page.organizationRole === 'folder' ? 'container' : 'document',
      version: version(page, revision), canHaveChildren: true, stateRevision: pageMutationRevision(page),
      parent: target(page.spaceId, page.parentId ?? 'root'),
      mediaType: revision.mediaType,
      identityConfidence: 'confirmed', deleted: page.lifecycle !== 'active' }
  }
  const adapter: DataAdapter = {
    sourceKind: 'space',
    capabilities: { read: true, write: true, atomicReplace: true, conditionalWrite: true, rename: true,
      watch: true, historicalRead: true, contentSnapshot: true, stableIdentity: true, streaming: false },
    async authorize(access, value, action) {
      try {
        if (access.authorize && !await access.authorize(value, action)) return false
        assert(access, value, action); return true
      } catch (error) {
        if (error instanceof SpaceStateError) return false
        throw error
      }
    },
    async stat(access, ref) {
      if (!await adapter.authorize(access, ref.target, 'read')) return failure('forbidden', 'Current source authorization denied the operation')
      assert(access, ref.target, 'read')
      if (ref.anchor !== undefined && ref.anchor.kind !== 'block') return failure('unsupported', 'Page anchors must identify a retained prose block')
      if (ref.target.objectId === 'root') {
        if (ref.selection.mode !== 'current') return failure('version_unavailable', 'Historical hierarchy requires a retained tree snapshot')
        const space = registry.getSpace(ref.target.scopeId)
        if (space === undefined) return failure('not_found', 'The space is unavailable')
        const children = []
        for (const page of registry.listPages(space.id)) {
          if (page.lifecycle === 'active' && await adapter.authorize(access, target(space.id, page.id), 'read')) children.push([page.id, pageState(page)])
        }
        children.sort()
        return { status: 'resolved', value: { target: ref.target, name: space.title, kind: 'container',
          version: { target: ref.target, versionId: digest(JSON.stringify(children)), createdAt: Date.parse(space.updatedAt),
            availability: 'metadata-only', retention: 'observed' }, identityConfidence: 'confirmed' } }
      }
      const page = requirePage(ref.target.objectId)
      const revision = revisionFor(access, ref.target, ref.selection.mode === 'pinned' ? ref.selection.versionId : undefined)
      if (revision === undefined) return failure('version_unavailable', 'The exact authorized page revision is unavailable')
      if (ref.anchor !== undefined && !findBlock(revision.blocks, ref.anchor.value)) return failure('version_unavailable', 'The selected block is unavailable in this exact revision')
      return { status: 'resolved', value: object(page, revision) }
    },
    async list(access, value, options) {
      if (!await adapter.authorize(access, value, 'read')) return failure('forbidden', 'Current source authorization denied the operation')
      assert(access, value, 'read')
      const allPages = registry.listPages(value.scopeId).filter(page => page.lifecycle === 'active'
        && page.parentId === (value.objectId === 'root' ? null : value.objectId)).sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
      const pages = []
      for (const page of allPages) if (await adapter.authorize(access, target(value.scopeId, page.id), 'read')) pages.push(page)
      const clipped = pages.length !== allPages.length
      const generation = digest(JSON.stringify(pages.map(page => [page.id, pageState(page)])))
      let offset = 0
      if (options.cursor !== undefined) {
        const [rev, position] = options.cursor.split(':')
        if (rev !== generation || !/^\d+$/.test(position ?? '')) return failure('conflict', 'The tree changed; restart its listing')
        offset = Number(position)
      }
      const items: DataObject[] = []
      let at = offset
      for (; at < pages.length && items.length < options.limit; at++) {
        const page = pages.at(at)
        if (page === undefined) break
        if (!await adapter.authorize(access, target(value.scopeId, page.id), 'read')) continue
        const row = await adapter.stat(access, reference(target(value.scopeId, page.id)))
        if (row.status === 'resolved') items.push(row.value)
      }
      return { status: 'resolved', value: { items, revision: generation, completeness: clipped ? 'partial' : 'complete',
        ...(at < pages.length ? { nextCursor: `${generation}:${at}` } : {}) } }
    },
    async read(access, ref, options) {
      const resolved = await adapter.stat(access, ref)
      if (resolved.status !== 'resolved') return resolved
      if (ref.target.objectId === 'root') return failure('unsupported', 'List a space root instead of reading its body')
      const revision = revisionFor(access, ref.target, resolved.value.version.versionId)
      if (revision === undefined) return failure('version_unavailable', 'The exact revision is unavailable')
      const blob = revision.blobId === null ? undefined : registry.getBlob(revision.blobId)
      if (revision.text === null && blob === undefined) return failure('version_unavailable', 'Only metadata was retained for this revision')
      const block = ref.anchor === undefined ? undefined : findBlock(revision.blocks, ref.anchor.value)
      let bytes: Buffer
      if (block !== undefined) bytes = Buffer.from(JSON.stringify(block))
      else if (revision.text !== null) bytes = Buffer.from(revision.text)
      else if (blob !== undefined) bytes = Buffer.from(blob.data, 'base64')
      else return failure('version_unavailable', 'Only metadata was retained for this revision')
      const slice = bytes.subarray(options.offset, options.offset + options.maxBytes)
      // Base64 keeps arbitrary byte windows exact, including split UTF-8 code points.
      return { status: 'resolved', value: { object: resolved.value, content: slice.toString('base64'), encoding: 'base64',
        offset: options.offset, totalBytes: bytes.length, truncated: options.offset + slice.length < bytes.length } }
    },
    async history(access, value, options) {
      if (!await adapter.authorize(access, value, 'read')) return failure('forbidden', 'Current source authorization denied the operation')
      assert(access, value, 'read')
      if (value.objectId === 'root') return failure('unsupported', 'Use retained snapshots for hierarchy history')
      if (options.cursor !== undefined && !/^\d+$/.test(options.cursor)) return failure('invalid_request', 'Invalid revision cursor')
      const rows = registry.pageRevisions(value.objectId, access.actorId, options.limit,
        options.cursor === undefined ? null : Number(options.cursor))
      const page = requirePage(value.objectId)
      const items = rows.items.flatMap((row) => {
        const revision = revisionFor(access, target(page.spaceId, page.id), row.id)
        return revision === undefined ? [] : [version(page, revision)]
      })
      return { status: 'resolved', value: { items, completeness: items.length === rows.items.length ? 'complete' : 'partial',
        ...(rows.nextBeforeSequence === null ? {} : { nextCursor: String(rows.nextBeforeSequence) }) } }
    },
    async apply(access, operation, requestId): Promise<DataOperationReceipt> {
      const bad = (status: 'unsupported' | 'conflict' | 'invalid_request', message: string): DataOperationReceipt =>
        ({ operationId: operation.operationId, status: 'failed', failure: failure(status, message) })
      if (!await adapter.authorize(access, operation.target, 'write')) return { operationId: operation.operationId, status: 'failed', failure: failure('forbidden', 'Current source authorization denied the operation') }
      assert(access, operation.target, 'write')
      const page = registry.getPage(operation.target.objectId)
      if (operation.type !== 'create' && page === undefined) return bad('invalid_request', 'Select an existing page')
      if (page?.bodyKind === 'mount-file') return bad('unsupported', 'Use the files source to modify a mounted file')
      if (operation.type !== 'create' && operation.expectedVersion !== page?.headRevisionId) return bad('conflict', 'Read the current revision before changing the page')
      if (['rename', 'move', 'delete'].includes(operation.type) && operation.expectedStateRevision === undefined) return bad('conflict', 'Read the complete page state revision before changing its metadata')
      const expectedVersion = operation.expectedVersion
      const expectedStateRevision = operation.expectedStateRevision ?? (page === undefined ? undefined : pageMutationRevision(page))
      const authorize = () => {
        assert(access, operation.target, 'write')
        const confirmation = operation.type === 'move' ? 'move' : operation.type === 'restore' ? 'restore' : 'edit'
        if (registry.getSpace(operation.target.scopeId)?.settings.confirm[confirmation] === 'confirm') throw new SpaceStateError('page/forbidden', 'This space requires confirmation before changes')
      }
      authorize()
      let id = operation.target.objectId
      try {
        switch (operation.type) {
          case 'create': {
            if (!operation.name || operation.encoding === 'base64') return bad('invalid_request', 'A text page needs a title and UTF-8 content')
            const parentId = operation.target.objectId === 'root' ? null : operation.target.objectId
            const created = access.workSetId !== undefined && parentId !== null
              ? await registry.createWorkSetPage(access.workSetId, parentId, operation.name, operation.content ?? '', authorize)
              : await registry.createPage({ spaceId: operation.target.scopeId, parentId, title: operation.name,
                kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: operation.content ?? '',
                actorId: access.actorId, requestId: `data:${requestId}:${operation.operationId}` }, authorize)
            id = created.page.id; break
          }
          case 'edit':
            if (expectedVersion === undefined) return bad('conflict', 'Read the current revision before changing the page')
            if (operation.content === undefined || operation.encoding === 'base64') return bad('invalid_request', 'A text edit needs UTF-8 content')
            await registry.appendRevision(id, expectedVersion, { text: operation.content },
              { authorPrincipalId: access.actorId,
                preconditions: { ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }), authorize } }); break
          case 'rename':
            if (!operation.name) return bad('invalid_request', 'A page title cannot be empty')
            await registry.updatePage(id, { title: operation.name }, operation.expectedVersion, page?.title,
              { ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }), authorize }); break
          case 'move': {
            const destination = operation.destination
            if (!destination || destination.sourceKind !== 'space' || destination.scopeId !== operation.target.scopeId) return bad('unsupported', 'Move requires a parent in the same space')
            assert(access, destination, 'write')
            await registry.movePage(id, destination.objectId === 'root' ? null : destination.objectId, null, access.actorId,
              { ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }), authorize: () => { authorize(); assert(access, destination, 'write') } }); break
          }
          case 'delete': await registry.trashPage(id, { ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }), authorize }); break
          case 'restore':
            if (expectedVersion === undefined) return bad('conflict', 'Read the current revision before changing the page')
            if (!operation.restoreVersionId || !registry.resolveReadableRevision(id, access.actorId, operation.restoreVersionId)) return bad('invalid_request', 'Select an authorized retained revision')
            await registry.restoreRevision(id, operation.restoreVersionId, { expectedHeadId: expectedVersion,
              authorPrincipalId: access.actorId,
              preconditions: { ...(expectedStateRevision === undefined ? {} : { expectedStateRevision }), authorize } }); break
          default: return bad('unsupported', 'This operation is not supported by the space source')
        }
      } catch (error) {
        if (error instanceof SpaceRevisionConflictError) return bad('conflict', 'The page head changed; reload before retrying')
        if (error instanceof SpaceStateError) return { operationId: operation.operationId, status: 'failed', failure: pageFailure(error) }
        // An unexpected ledger rejection can follow a committed source write.
        return { operationId: operation.operationId, status: 'unknown_outcome', failure: { status: 'unknown_outcome', message: String(error) } }
      }
      const resolved = await adapter.stat(access, reference(target(operation.target.scopeId, id)))
      return { operationId: operation.operationId, status: 'complete', ...(resolved.status === 'resolved' ? { object: resolved.value } : {}) }
    },
    observe(listener) { return ctx.on('space/changed', (event) =>{  listener({ target: target(event.spaceId, 'root'), kind: 'rescan-required' }) }) },
  }
  return {
    ...adapter,
    stat: (...args) => guarded(() => adapter.stat(...args)),
    list: (...args) => guarded(() => adapter.list(...args)),
    read: (...args) => guarded(() => adapter.read(...args)),
    history: (...args) => guarded(() => adapter.history(...args)),
  }
}

function pageFailure(error: SpaceStateError) {
  switch (error.code) {
    case 'page/revision-conflict': case 'page/cycle': case 'illegal-transition':
      return failure('conflict', error.message)
    case 'page/not-found': return failure('not_found', 'The page is unavailable')
    default: return failure('forbidden', 'Current source permissions denied the operation')
  }
}

async function guarded<T>(operation: () => Promise<DataResult<T>>): Promise<DataResult<T>> {
  try { return await operation() } catch (error) {
    if (error instanceof SpaceStateError) return pageFailure(error)
    throw error
  }
}

function findBlock(blocks: readonly Revision['blocks'][number][], id: string): Revision['blocks'][number] | undefined {
  for (const block of blocks) {
    if (block.id === id) return block
    if ('children' in block && block.children) {
      const child = findBlock(block.children, id)
      if (child) return child
    }
  }
  return undefined
}


/**
 * Collect current authorized revision roots from the ledger projection, including task inputs, retained candidate outputs,
 * every immutable acceptance and delivery version, observed execution reads, fixed references, citations, and comment attachments.
 * The Data Tree rechecks every target permission.
 * @param ctx - Authoritative space ledger.
 * @returns trusted retention-root provider without copying or exposing hidden ledger records.
 */
export function spaceRetentionRoots(ctx: Context): (access: DataAccess) => Promise<readonly DataReference[]> {
  return (access) => {
    const roots: DataReference[] = []
    for (const space of ctx.spaceRegistry.visibleSpaces(access.actorId)) {
      if (!access.scopes.some(scope => scope.sourceKind === 'space' && scope.scopeId === space.id)) continue
      const snapshot = ctx.spaceRegistry.snapshot(space.id, access.actorId)
      roots.push(...ctx.spaceRegistry.taskEvidenceReadReferences(space.id, access.actorId))
      const pins = [...snapshot.revisions.map(revision => ({ pageId: revision.pageId, revisionId: revision.id })),
        ...snapshot.acceptances.flatMap(acceptance => [...acceptance.artifacts ?? [], ...acceptance.reviewedInputs ?? []]),
        ...ctx.spaceRegistry.deliveryRetentionPins(space.id, access.actorId),
        ...ctx.spaceRegistry.taskEvidenceRetentionPins(space.id, access.actorId)]
      const seen = new Set<string>()
      for (const pin of pins) {
        const key = JSON.stringify([pin.pageId, pin.revisionId])
        if (seen.has(key) || ctx.spaceRegistry.resolveReadableRevision(pin.pageId, access.actorId, pin.revisionId) === undefined) continue
        seen.add(key)
        roots.push({ target: target(space.id, pin.pageId), selection: { mode: 'pinned', versionId: pin.revisionId } })
      }
    }
    return Promise.resolve(roots)
  }
}

/**
 * Project existing authorized page references as a rebuildable backlink index without creating another page authority.
 * @param ctx - Authoritative page reference ledger.
 * @returns trusted source query whose results receive fresh endpoint checks in the Data Tree.
 */
export function spaceBacklinks(ctx: Context): (access: DataAccess, target: DataTarget) => Promise<readonly DataBacklink[]> {
  return (access, requested) => {
    if (requested.sourceKind !== 'space') return Promise.resolve([])
    const links: DataBacklink[] = []
    for (const space of ctx.spaceRegistry.visibleSpaces(access.actorId)) {
      if (!access.scopes.some(scope => scope.sourceKind === 'space' && scope.scopeId === space.id)) continue
      for (const item of ctx.spaceRegistry.snapshot(space.id, access.actorId).references) {
        if (item.toSpaceId !== requested.scopeId || item.toPageId !== requested.objectId) continue
        links.push({ linkId: `space:${space.id}:${item.id}`, source: reference(target(item.fromSpaceId, item.fromPageId)),
          target: { target: target(item.toSpaceId, item.toPageId), selection: item.pin === 'head' ? { mode: 'current' } : { mode: 'pinned', versionId: item.pin },
            ...(item.anchor === null ? {} : { anchor: { kind: 'block', value: item.anchor } }) }, purpose: item.kind })
      }
    }
    return Promise.resolve(links)
  }
}
