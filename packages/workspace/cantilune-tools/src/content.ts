/** Shared authorized logical-space and content application operations. @module dsh-cantilune-tools/content */

import { createHash, randomUUID } from 'node:crypto'
import SpaceRegistry, { pageMutationRevision, SpaceStateError } from '@moonweaveai/cantilune-space'
import { proseBlock } from '@moonweaveai/cantilune-space/types'
import type { PageRecord, RevisionRecord, ProseBlock, ReferenceRecord } from '@moonweaveai/cantilune-space/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { NativeReadObservation, NativeReadObserver } from './read-evidence.ts'
import type { CantiluneArguments, CantiluneExecution } from './types.ts'

type StoredPage = PageRecord & { readonly id: string }
type StoredRevision = RevisionRecord & { readonly id: string }
type ContentOperation = 'spaceQuery' | 'spaceApply' | 'contentFind' | 'contentRead' | 'contentEdit' | 'contentOrganize'

/** A supported semantic request was denied or cannot be represented by this deployment. */
export class ContentCapabilityError extends Error {
  override readonly name = 'ContentCapabilityError'
  /**
   * @param code - stable failure identity.
   * @param message - affected operation and safe correction.
   */
  constructor(readonly code: 'INVALID_ARGUMENT' | 'NOT_FOUND' | 'FORBIDDEN' | 'REVISION_CONFLICT' | 'APPROVAL_REQUIRED' | 'UNSUPPORTED_OPERATION', message: string) {
    super(`${code}: ${message}`)
  }
}

/** Trusted authority retained by one native Agent execution, never accepted from tool arguments. */
export interface ContentCapabilityContext {
  readonly spaceId: string
  readonly actorId: string
  /** Reject pages outside the live readable work set and unreadable explicit revisions. */
  readonly assertRead: (pageId: string, revisionId?: string) => void
  /** Reject pages outside the live writable work set or current principal permissions. */
  readonly assertWrite: (pageId: string) => void
  /** Authorize lifecycle restoration of a trashed node without enabling ordinary reads or writes. */
  readonly assertRestore?: (pageId: string) => void
  /** Space management and creation require separate explicit authority beyond a page work set. */
  readonly assertSpace: (spaceId: string | null, action: 'read' | 'manage' | 'create') => void
  /** Reject a destination outside the authorized writable subtree, including unapproved root creation. */
  readonly assertDestination: (spaceId: string, parentId: string | null) => void
  /** Resolve a fixed delegated input or a current writable head without widening its revision grant. */
  readonly readRevision: (pageId: string, revisionId?: string) => StoredRevision
  /** Register a durably created or edited revision as this execution's output before returning its identity. */
  readonly onOutput?: (pageId: string, revisionId: string) => Promise<void>
  /** Persist exact successfully returned read metadata under the logged tool call. */
  readonly onRead?: NativeReadObserver
  /**
   * Share current review authority only during synchronous projection; release it before awaiting read persistence.
   * @param read - synchronous content projection or final exact-pin validation.
   * @returns the callback result after its authorization scope is released.
   */
  readonly withObservation?: <T>(read: () => T) => T
  /** Separately authorized filesystem provider; absence rejects physical actions before mutation. */
  readonly fileOrganize?: (args: CantiluneArguments<'contentOrganize'>, signal: AbortSignal) => Promise<JsonValue>
}

/** Convert typed ledger data to the canonical JSON representation expected by native tools. */
function json(value: object): JsonValue { return JSON.parse(JSON.stringify(value)) as JsonValue }

/** Require a concrete selector before constructing a durable command. */
function required(value: string | undefined, field: string): string {
  if (value === undefined || value.trim() === '') throw new ContentCapabilityError('INVALID_ARGUMENT', `${field} is required`)
  return value
}

/** Validate title bounds before reserving a durable mutation. */
function title(value: string | undefined, maximum: number, field: string): string {
  const result = required(value, field)
  if (result.length > maximum) throw new ContentCapabilityError('INVALID_ARGUMENT', `${field} exceeds ${maximum} characters`)
  return result
}

/** Validate a required action-specific model field. */
function needed<T>(value: T | undefined | null, field: string): T {
  if (value === undefined || value === null) throw new ContentCapabilityError('INVALID_ARGUMENT', `${field} is required`)
  return value
}

/** Stable list offset; a new query starts a new traversal. */
function offset(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  if (!/^(0|[1-9]\d*)$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) {
    throw new ContentCapabilityError('INVALID_ARGUMENT', 'cursor must be a continuation returned by this query')
  }
  return Number(cursor)
}

/** Return a bounded page with an explicit continuation. */
function pageOf(items: readonly object[], limit = 50, cursor?: string): JsonValue {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ContentCapabilityError('INVALID_ARGUMENT', 'limit must be from 1 to 100')
  const start = offset(cursor)
  const values = items.slice(start, start + limit)
  const truncated = start + values.length < items.length
  return json({ items: values, nextCursor: truncated ? String(start + values.length) : null, truncated })
}

/** Model-facing content kinds are independent of the ledger's storage representation. */
function contentKind(page: PageRecord): string {
  if (page.project !== undefined || page.organizationRole === 'project') return 'project'
  if (page.kind === 'task') return 'task'
  if (page.bodyKind === 'file' || page.bodyKind === 'mount-file') return 'file_ref'
  if (page.bodyKind === 'external') return 'external_ref'
  if (page.kind === 'organization') return 'collection'
  return 'page'
}

/** Locate nested blocks without replacing stable identities elsewhere in the document. */
function locate(blocks: ProseBlock[], id: string): { siblings: ProseBlock[]; index: number } | undefined {
  for (const [index, block] of blocks.entries()) {
    if (block.id === id) return { siblings: blocks, index }
    if (block.type === 'callout' || block.type === 'toggle') {
      const found = locate(block.children ?? [], id)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** Validate every patch against a detached document before appending one immutable revision. */
function patchedBlocks(source: readonly ProseBlock[], patches: NonNullable<CantiluneArguments<'contentEdit'>['patches']>): ProseBlock[] {
  const blocks = structuredClone([...source])
  for (const patch of patches) {
    const existing = locate(blocks, patch.blockId)
    if (patch.operation === 'insert') {
      if (existing !== undefined) throw new ContentCapabilityError('INVALID_ARGUMENT', `block '${patch.blockId}' already exists`)
      if (patch.block === undefined || patch.block.id !== patch.blockId) throw new ContentCapabilityError('INVALID_ARGUMENT', 'insert requires a matching block id')
      const next = proseBlock.parse(patch.block)
      const before = patch.beforeBlockId === undefined ? undefined : locate(blocks, patch.beforeBlockId)
      if (patch.beforeBlockId !== undefined && before === undefined) throw new ContentCapabilityError('NOT_FOUND', 'insertion destination block is unavailable')
      if (before === undefined) blocks.push(next)
      else before.siblings.splice(before.index, 0, next)
      continue
    }
    if (existing === undefined) throw new ContentCapabilityError('NOT_FOUND', `block '${patch.blockId}' is unavailable`)
    if (patch.operation === 'delete') { existing.siblings.splice(existing.index, 1); continue }
    if (patch.operation === 'replace') {
      if (patch.block === undefined || patch.block.id !== patch.blockId) throw new ContentCapabilityError('INVALID_ARGUMENT', 'replace preserves the addressed block id')
      existing.siblings[existing.index] = proseBlock.parse(patch.block)
      continue
    }
    if (patch.beforeBlockId === patch.blockId) continue
    const [moved] = existing.siblings.splice(existing.index, 1)
    if (moved === undefined) throw new ContentCapabilityError('NOT_FOUND', 'the moved block is unavailable')
    const before = patch.beforeBlockId === undefined ? undefined : locate(blocks, patch.beforeBlockId)
    if (patch.beforeBlockId !== undefined && before === undefined) throw new ContentCapabilityError('INVALID_ARGUMENT', 'move destination is unavailable or is inside the moved block')
    if (before === undefined) blocks.push(moved)
    else before.siblings.splice(before.index, 0, moved)
  }
  const ids = new Set<string>()
  const check = (items: readonly ProseBlock[]): void => {
    for (const block of items) {
      if (ids.has(block.id)) throw new ContentCapabilityError('INVALID_ARGUMENT', `duplicate block id '${block.id}'`)
      ids.add(block.id)
      if (block.type === 'toggle' || block.type === 'callout') check(block.children ?? [])
    }
  }
  check(blocks)
  return blocks
}

/**
 * Build shared space/content operations for one trusted principal and delegation.
 * Read and write checks run on every invocation and receipt replay; mutation revisions
 * are checked again inside the ledger's write queue. Physical file changes are delegated
 * only to an explicitly supplied safe adapter. Content projection releases synchronous
 * authority before read persistence; every returned pin is checked again before acknowledgement.
 * @param registry - authoritative application ledger.
 * @param context - immutable execution identity and current-scope checks.
 * @returns six semantic operations consumed by the scoped native tools.
 */
export function createContentCapabilities(registry: SpaceRegistry,
  context: ContentCapabilityContext): Pick<CantiluneExecution, ContentOperation> {
  const read = (pageId: string, revisionId?: string): { page: StoredPage; revision: StoredRevision } => {
    context.assertRead(pageId, revisionId)
    const page = registry.getPage(pageId)
    if (page === undefined || page.spaceId !== context.spaceId) throw new ContentCapabilityError('NOT_FOUND', 'content is unavailable in this execution scope')
    const revision = context.readRevision(pageId, revisionId)
    registry.assertPageAction(pageId, context.actorId, 'read', revision.id)
    return { page, revision }
  }
  const write = (pageId: string): StoredPage => {
    context.assertWrite(pageId)
    registry.assertPageAction(pageId, context.actorId, 'write')
    const page = registry.getPage(pageId)
    if (page === undefined || page.spaceId !== context.spaceId) throw new ContentCapabilityError('NOT_FOUND', 'content is unavailable in this execution scope')
    return page
  }
  const restorable = (pageId: string): StoredPage => {
    const authorize = context.assertRestore ?? context.assertWrite
    authorize(pageId)
    registry.assertPageAction(pageId, context.actorId, 'write')
    const page = registry.getPage(pageId)
    if (page === undefined || page.spaceId !== context.spaceId || page.lifecycle !== 'trashed') {
      throw new ContentCapabilityError('NOT_FOUND', 'the trashed content is unavailable in this execution scope')
    }
    return page
  }
  const canRead = (pageId: string): boolean => {
    try { read(pageId); return true } catch (error) {
      if (error instanceof SpaceStateError || error instanceof ContentCapabilityError) return false
      throw error
    }
  }
  const metadata = (page: StoredPage, revision: StoredRevision) => ({ nodeId: page.id, spaceId: page.spaceId,
    kind: contentKind(page), title: page.title, parentNodeId: page.parentId !== null && canRead(page.parentId) ? page.parentId : null,
    revisionId: revision.id, expectedRevision: pageMutationRevision(page), status: page.lifecycle,
    mediaType: revision.mediaType, sourceRef: { nodeId: page.id, spaceId: page.spaceId, revision: revision.id },
    file: page.bodyKind === 'prose' ? null : { fileName: revision.fileName, byteSize: revision.byteSize,
      digest: revision.digest, mountId: revision.mountId, relativePath: page.mountRelativePath,
      externalUri: revision.externalUri },
  })
  const relations = (pageId: string): (ReferenceRecord & { readonly id: string })[] => registry
    .snapshot(context.spaceId, context.actorId).references
    .filter(reference => (reference.fromPageId === pageId || reference.toPageId === pageId)
      && canRead(reference.fromPageId) && canRead(reference.toPageId))
  const sameSpace = (spaceId: string): void => {
    if (spaceId !== context.spaceId) throw new ContentCapabilityError('FORBIDDEN', 'this operation belongs to a different logical space')
    context.assertSpace(spaceId, 'read')
    if (context.actorId !== 'owner' && !registry.listMembers(spaceId).some(member => member.principalId === context.actorId)) {
      throw new ContentCapabilityError('FORBIDDEN', 'current membership is required to read this logical space')
    }
  }
  const expected = (pageId: string, value: string | undefined): StoredPage => {
    const page = write(pageId)
    if (page.lifecycle !== 'active' || page.locked) throw new ContentCapabilityError('FORBIDDEN', 'content must be active and unlocked before editing')
    if (pageMutationRevision(page) !== required(value, 'expectedRevision')) {
      throw new ContentCapabilityError('REVISION_CONFLICT', 'content or properties changed; read the content before retrying with a new requestId')
    }
    return page
  }
  const confirm = (action: 'edit' | 'move' | 'restore'): void => {
    const space = registry.getSpace(context.spaceId)
    if (space === undefined) throw new ContentCapabilityError('NOT_FOUND', 'the logical space is unavailable')
    if (space.settings.confirm[action] === 'confirm') throw new ContentCapabilityError('APPROVAL_REQUIRED', `this space requires human confirmation before ${action}`)
  }
  const command = (operation: string, requestId: string, input: object, signal: AbortSignal,
    authorize: (cachedResult?: JsonValue) => void, execute: () => Promise<JsonValue>, precondition?: () => void): Promise<JsonValue> => {
    signal.throwIfAborted()
    return registry.runNativeCommand({ spaceId: context.spaceId, actorId: context.actorId, operation, requestId, input: json(input) },
      (cached) => { signal.throwIfAborted(); authorize(cached) }, execute, precondition)
  }
  const spaceSummary = (spaceId: string) => {
    sameSpace(spaceId)
    const space = registry.getSpace(spaceId)
    if (space === undefined) throw new ContentCapabilityError('NOT_FOUND', 'the logical space is unavailable')
    const pages = registry.listPages(spaceId).filter(page => page.lifecycle === 'active' && canRead(page.id))
    return { spaceId: space.id, title: space.title, revision: space.revision,
      status: space.archived ? 'archived' : 'active', homeNodeId: space.homeNodeId !== null && canRead(space.homeNodeId) ? space.homeNodeId : null,
      counts: { content: pages.length, tasks: pages.filter(page => page.kind === 'task').length,
        projects: pages.filter(page => page.project !== undefined).length } }
  }
  return {
    async spaceQuery(args, signal) {
      signal.throwIfAborted()
      if (args.view === 'list') return await Promise.resolve(pageOf([spaceSummary(context.spaceId)], args.limit, args.cursor))
      const spaceId = args.view === 'current' ? context.spaceId : required(args.spaceId, 'spaceId')
      sameSpace(spaceId)
      return await Promise.resolve(json(spaceSummary(spaceId)))
    },
    async spaceApply(args, signal) {
      const targetSpaceId = args.action === 'create' ? context.spaceId : required(args.spaceId, 'spaceId')
      const authorize = (cached?: JsonValue): void => {
        if (args.action === 'create') {
          context.assertSpace(null, 'create')
          if (cached !== undefined && cached !== null && !Array.isArray(cached) && typeof cached === 'object'
            && typeof cached['spaceId'] === 'string') context.assertSpace(cached['spaceId'], 'read')
        }
        else {
          sameSpace(targetSpaceId); context.assertSpace(targetSpaceId, 'manage')
          registry.requireEditor(targetSpaceId, context.actorId)
          if (context.actorId !== 'owner' && !registry.listMembers(targetSpaceId).some(member => member.principalId === context.actorId
            && (member.role === 'owner' || member.role === 'admin'))) throw new ContentCapabilityError('FORBIDDEN', 'space management requires a current administrator')
        }
      }
      const precondition = (): void => {
        if (args.action === 'create' || args.action === 'update') title(args.changes?.title, 200, 'changes.title')
        if (args.action !== 'create' && registry.getSpace(targetSpaceId)?.revision !== args.expectedRevision) {
          throw new ContentCapabilityError('REVISION_CONFLICT', 'space revision changed; read the space before retrying with a new requestId')
        }
      }
      return command('canti_space_apply', args.requestId, args, signal, authorize, async () => {
        if (args.action === 'create') {
          const space = await registry.createSpace(required(args.changes?.title, 'changes.title'), null, context.actorId)
          if (context.actorId !== 'owner') await registry.setMember(space.id, context.actorId, 'owner')
          const home = await registry.createPage({ spaceId: space.id, title: space.title, kind: 'content', bodyKind: 'prose',
            mediaType: 'text/plain', text: '', actorId: context.actorId, requestId: `${args.requestId}:home` })
          const completed = await registry.setSpaceHome(space.id, home.page.id, context.actorId, {
            expectedRevision: space.revision, authorize: () => { context.assertSpace(null, 'create') },
          })
          return json({ spaceId: space.id, title: space.title, homeNodeId: home.page.id, revision: completed.revision, status: 'active' })
        }
        const checks = { expectedRevision: needed(args.expectedRevision, 'expectedRevision'), authorize }
        const space = args.action === 'update'
          ? await registry.renameSpace(targetSpaceId, required(args.changes?.title, 'changes.title'), checks)
          : await registry.setArchived(targetSpaceId, args.action === 'archive', checks)
        return json({ spaceId: space.id, title: space.title, revision: space.revision, status: space.archived ? 'archived' : 'active' })
      }, precondition)
    },
    async contentFind(args, signal) {
      signal.throwIfAborted(); sameSpace(args.spaceId)
      const scope = args.scope?.nodeId
      if (args.operation === 'relations' && scope === undefined) {
        throw new ContentCapabilityError('INVALID_ARGUMENT', 'relations discovery requires a scoped nodeId')
      }
      if (scope !== undefined) read(scope)
      const under = (page: StoredPage): boolean => {
        if (scope === undefined) return true
        let id: string | null = page.id
        const seen = new Set<string>()
        while (id !== null && !seen.has(id)) {
          if (id === scope) return true
          seen.add(id); id = registry.getPage(id)?.parentId ?? null
        }
        return false
      }
      const related = args.operation === 'relations' && scope !== undefined
        ? new Set(relations(scope).flatMap(reference => [reference.fromPageId, reference.toPageId])) : null
      const query = args.query?.trim().toLocaleLowerCase() ?? ''
      const pages = registry.listPages(context.spaceId).filter(page => page.lifecycle === 'active' && canRead(page.id)
        && (related === null ? under(page) : page.id !== scope && related.has(page.id))
        && (args.types === undefined || args.types.some(type => type === contentKind(page))))
        .flatMap((page) => {
          const { revision } = read(page.id)
          if (query !== '' && !page.title.toLocaleLowerCase().includes(query) && !(revision.text ?? '').toLocaleLowerCase().includes(query)) return []
          return [{ ...metadata(page, revision), summary: revision.text?.slice(0, 160) ?? null,
            createdAt: page.createdAt, updatedAt: page.updatedAt }]
        })
      pages.sort((left, right) => args.sort === 'updated_desc' ? right.updatedAt.localeCompare(left.updatedAt) || left.nodeId.localeCompare(right.nodeId)
        : args.sort === 'created_desc' ? right.createdAt.localeCompare(left.createdAt) || left.nodeId.localeCompare(right.nodeId)
          : left.title.localeCompare(right.title) || left.nodeId.localeCompare(right.nodeId))
      return await Promise.resolve(pageOf(pages, args.limit, args.cursor))
    },
    async contentRead(args, signal, call) {
      signal.throwIfAborted()
      if (args.refs.length < 1 || args.refs.length > 100) throw new ContentCapabilityError('INVALID_ARGUMENT', 'refs must contain from 1 to 100 references')
      if (args.view !== 'content' && args.refs.some(ref => ref.range !== undefined)) {
        throw new ContentCapabilityError('INVALID_ARGUMENT', 'character ranges require view content')
      }
      const project = () => {
        let remaining = args.limit ?? 16000
        if (!Number.isInteger(remaining) || remaining < 1 || remaining > 100000) throw new ContentCapabilityError('INVALID_ARGUMENT', 'limit must be from 1 to 100000')
        let truncated = false
        const items: JsonValue[] = [], observations: NativeReadObservation[] = []
        const observe = (page: StoredPage, revision: StoredRevision, ref: typeof args.refs[number],
          unit: string, start: number, end: number, partial = false): void => {
          observations.push({ reference: { target: { sourceKind: 'space', scopeId: page.spaceId, objectId: page.id },
            selection: { mode: 'pinned', versionId: revision.id },
            ...(ref.blockId === undefined ? {} : { anchor: { kind: 'block', value: ref.blockId } }) },
          digest: revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex')),
          range: { unit, start, end }, truncated: partial, availability: 'readable', retention: 'source' })
        }
        for (const ref of args.refs) {
          sameSpace(ref.spaceId)
          const { page, revision } = read(ref.nodeId, ref.revision)
          const base = metadata(page, revision)
          if (args.view === 'metadata') { items.push(json(base)); observe(page, revision, ref, 'metadata', 0, 1); continue }
          if (args.view === 'relations') {
            const all = relations(page.id)
            const selected = all.slice(0, 100)
            items.push(json({ ...base, relations: selected, truncated: all.length > selected.length }))
            truncated ||= all.length > selected.length
            observe(page, revision, ref, 'relations', 0, selected.length, all.length > selected.length)
            continue
          }
          if (page.bodyKind !== 'prose') {
            if (ref.range !== undefined || ref.blockId !== undefined) {
              throw new ContentCapabilityError('UNSUPPORTED_OPERATION', 'read file ranges through the filesystem or external provider')
            }
            items.push(json(base)); observe(page, revision, ref, 'metadata', 0, 1); continue
          }
          const selected = ref.blockId === undefined ? revision.blocks : (() => {
            const found = locate([...revision.blocks], ref.blockId)
            if (found === undefined) throw new ContentCapabilityError('NOT_FOUND', `block '${ref.blockId}' is unavailable in the selected revision`)
            return [needed(found.siblings[found.index], 'selected block')]
          })()
          if (ref.range !== undefined) {
            if (args.view !== 'content') throw new ContentCapabilityError('INVALID_ARGUMENT', 'character ranges require view content')
            const selectedBlock = selected[0]
            const sourceText = ref.blockId === undefined ? revision.text ?? ''
              : selectedBlock !== undefined && 'text' in selectedBlock ? selectedBlock.text : ''
            if (ref.range.start < 0 || ref.range.end < ref.range.start || ref.range.end > sourceText.length) {
              throw new ContentCapabilityError('INVALID_ARGUMENT', 'range must be a half-open character interval within the selected content')
            }
            const requested = sourceText.slice(ref.range.start, ref.range.end)
            const text = requested.slice(0, remaining)
            const partial = text.length < requested.length
            remaining -= text.length; truncated ||= partial
            items.push(json({ ...base, text, range: { start: ref.range.start, end: ref.range.start + text.length },
              totalCharacters: sourceText.length, truncated: partial }))
            observe(page, revision, ref, 'characters', ref.range.start, ref.range.start + text.length, partial)
            continue
          }
          const blocks: JsonValue[] = []
          const candidates = args.view === 'outline' ? selected.filter(block => block.type === 'heading') : selected
          if (candidates.length === 0 && args.view === 'content') {
            const text = (revision.text ?? '').slice(0, remaining)
            remaining -= text.length; const partial = text.length < (revision.text?.length ?? 0); truncated ||= partial
            items.push(json({ ...base, text, truncated: partial }))
            observe(page, revision, ref, 'characters', 0, text.length, partial); continue
          }
          let partial = false
          for (const block of candidates) {
            const encoded = JSON.stringify(block)
            if (encoded.length <= remaining) { blocks.push(json(block)); remaining -= encoded.length; continue }
            const excerpt = 'text' in block && remaining > 0 ? block.text.slice(0, remaining) : ''
            blocks.push({ id: block.id, type: block.type, excerpt, truncated: true }); remaining -= excerpt.length
            partial = true; break
          }
          truncated ||= partial
          items.push(json({ ...base, blocks, truncated: partial }))
          observe(page, revision, ref, args.view === 'outline' ? 'outline' : 'blocks', 0, blocks.length, partial)
        }
        return { items, truncated, observations }
      }
      const { items, truncated, observations } = context.withObservation === undefined ? project() : context.withObservation(project)
      if (context.onRead !== undefined && call !== undefined) {
        for (const [index, observation] of observations.entries()) await context.onRead(observation, call, index)
        const recheck = () => {
          signal.throwIfAborted()
          for (const observation of observations) {
            const { target, selection } = observation.reference
            if (selection.mode !== 'pinned') throw new Error('A returned content observation must select its exact revision')
            sameSpace(target.scopeId)
            read(target.objectId, selection.versionId)
          }
        }
        if (context.withObservation === undefined) recheck()
        else context.withObservation(recheck)
      }
      return await Promise.resolve({ items, truncated })
    },
    async contentEdit(args, signal) {
      sameSpace(args.spaceId)
      const nodeId = args.action === 'create' ? null : required(args.nodeId, 'nodeId')
      let preparedBlocks: ProseBlock[] | undefined
      const authorize = (cached?: JsonValue): void => {
        sameSpace(args.spaceId)
        if (nodeId === null) {
          context.assertDestination(args.spaceId, args.parentNodeId ?? null)
          if (cached !== undefined && cached !== null && !Array.isArray(cached) && typeof cached === 'object'
            && typeof cached['nodeId'] === 'string') context.assertRead(cached['nodeId'])
        }
        else write(nodeId)
        confirm(args.action === 'restore_revision' ? 'restore' : 'edit')
      }
      const precondition = (): void => {
        if (nodeId === null) {
          title(args.title, 300, 'title')
          if (args.blocks !== undefined) preparedBlocks = patchedBlocks(args.blocks.map(block => proseBlock.parse(block)), [])
          return
        }
        const page = expected(nodeId, args.expectedRevision)
        if (args.action === 'patch' && page.bodyKind !== 'prose') throw new ContentCapabilityError('UNSUPPORTED_OPERATION', 'use the filesystem or provider tool to edit file bytes')
        if (args.action === 'patch' && (args.patches === undefined || args.patches.length === 0)) throw new ContentCapabilityError('INVALID_ARGUMENT', 'patch requires ordered block patches')
        if (args.action === 'patch') preparedBlocks = patchedBlocks(context.readRevision(nodeId).blocks, needed(args.patches, 'patches'))
        if (args.action === 'set_properties' && args.properties === undefined) throw new ContentCapabilityError('INVALID_ARGUMENT', 'set_properties requires properties')
        if (args.properties?.title !== undefined) title(args.properties.title, 300, 'properties.title')
        if (args.properties?.tags?.some(tag => tag.length < 1 || tag.length > 40)) {
          throw new ContentCapabilityError('INVALID_ARGUMENT', 'property tags must contain from 1 to 40 characters')
        }
        if (args.action === 'restore_revision') {
          required(args.revisionId, 'revisionId')
          if (page.bodyKind === 'mount-file' || page.bodyKind === 'external') {
            throw new ContentCapabilityError('UNSUPPORTED_OPERATION', 'restore the original through its filesystem or external provider')
          }
          read(nodeId, args.revisionId)
        }
      }
      return command('canti_content_edit', args.requestId, args, signal, authorize, async () => {
        if (nodeId === null) {
          const blocks = preparedBlocks ?? [{ id: randomUUID(), type: 'paragraph' as const, text: args.text ?? '' }]
          const created = await registry.createPage({ spaceId: args.spaceId, title: required(args.title, 'title'),
            kind: 'content', bodyKind: 'prose',
            mediaType: 'text/plain', text: args.text ?? null, blocks, parentId: args.parentNodeId ?? null,
            actorId: context.actorId, requestId: args.requestId }, authorize)
          authorize()
          await context.onOutput?.(created.page.id, created.revision.id)
          context.assertRead(created.page.id, created.revision.id)
          return json({ nodeId: created.page.id, revisionId: created.revision.id, expectedRevision: pageMutationRevision(created.page) })
        }
        const page = expected(nodeId, args.expectedRevision)
        const checks = { expectedStateRevision: required(args.expectedRevision, 'expectedRevision'), authorize }
        if (args.action === 'set_properties') {
          const updated = await registry.updatePage(nodeId, needed(args.properties, 'properties'), page.headRevisionId, undefined, checks)
          authorize()
          await context.onOutput?.(nodeId, updated.headRevisionId)
          return json({ nodeId, revisionId: updated.headRevisionId, expectedRevision: pageMutationRevision(updated) })
        }
        const revision = args.action === 'restore_revision'
          ? await registry.restoreRevision(nodeId, required(args.revisionId, 'revisionId'), {
            expectedHeadId: page.headRevisionId, preconditions: checks, authorPrincipalId: context.actorId,
          })
          : await registry.editBlocks(nodeId, page.headRevisionId,
            needed(preparedBlocks, 'blocks'), context.actorId, checks)
        const updated = needed(registry.getPage(nodeId), 'updated page')
        authorize()
        await context.onOutput?.(nodeId, revision.id)
        return json({ nodeId, revisionId: revision.id, expectedRevision: pageMutationRevision(updated) })
      }, precondition)
    },
    async contentOrganize(args, signal) {
      const physical = args.action === 'file_move' || args.action === 'file_copy' || args.action === 'file_trash'
      if (physical && context.fileOrganize === undefined) throw new ContentCapabilityError('UNSUPPORTED_OPERATION', 'physical file organization requires an authorized Host file adapter')
      const authorize = (cached?: JsonValue): void => {
        sameSpace(context.spaceId)
        if (args.action === 'copy' || args.action === 'file_copy') {
          const source = read(args.targetId)
          registry.assertPageAction(args.targetId, context.actorId, 'copy')
          if (source.page.project !== undefined) context.assertSpace(context.spaceId, 'manage')
        }
        else if (args.action === 'restore') {
          if (registry.getPage(args.targetId)?.lifecycle === 'active') write(args.targetId)
          else restorable(args.targetId)
        } else if (args.action === 'trash' && registry.getPage(args.targetId)?.lifecycle === 'trashed') restorable(args.targetId)
        else write(args.targetId)
        if (args.action === 'move' || args.action === 'copy') {
          const spaceId = args.destination?.spaceId ?? context.spaceId
          if (spaceId !== context.spaceId) throw new ContentCapabilityError('FORBIDDEN', 'cross-space organization requires a separately authorized sharing operation')
          context.assertDestination(spaceId, args.destination?.parentNodeId ?? null)
          if (args.action === 'copy' && cached !== undefined && cached !== null && !Array.isArray(cached) && typeof cached === 'object'
            && typeof cached['nodeId'] === 'string') context.assertRead(cached['nodeId'])
        }
        if (args.action === 'link') {
          sameSpace(args.destination?.spaceId ?? context.spaceId)
          const target = read(required(args.destination?.parentNodeId, 'destination.parentNodeId'), args.reference?.revision)
          if (args.reference?.blockId !== undefined && locate([...target.revision.blocks], args.reference.blockId) === undefined) {
            throw new ContentCapabilityError('NOT_FOUND', 'the referenced block is unavailable in the selected revision')
          }
        }
        confirm(args.action === 'restore' ? 'restore' : 'move')
      }
      const precondition = (): void => {
        const page = args.action === 'copy' || args.action === 'file_copy' ? read(args.targetId).page
          : args.action === 'restore' ? restorable(args.targetId) : write(args.targetId)
        if (args.action !== 'restore' && args.action !== 'copy' && args.action !== 'file_copy'
          && (page.lifecycle !== 'active' || page.locked)) {
          throw new ContentCapabilityError('FORBIDDEN', 'content must be active and unlocked before organizing')
        }
        if (pageMutationRevision(page) !== args.expectedRevision) throw new ContentCapabilityError('REVISION_CONFLICT', 'content changed; read it before organizing with a new requestId')
        if ((args.action === 'move' || args.action === 'copy') && args.destination === undefined) {
          throw new ContentCapabilityError('INVALID_ARGUMENT', 'destination is required; omit parentNodeId inside it only for an authorized root')
        }
        if (args.action === 'copy' && page.bodyKind === 'mount-file') {
          throw new ContentCapabilityError('UNSUPPORTED_OPERATION', 'use file_copy with an authorized Host adapter to copy mounted files')
        }
        if (args.action === 'unlink') required(args.referenceId, 'referenceId')
      }
      return command('canti_content_organize', args.requestId, args, signal, authorize, async () => {
        if (physical) return needed(context.fileOrganize, 'Host file adapter')(args, signal)
        const checks = { expectedStateRevision: args.expectedRevision, authorize }
        if (args.action === 'restore') {
          const page = await registry.untrashPage(args.targetId, checks)
          return json({ nodeId: page.id, revisionId: page.headRevisionId,
            expectedRevision: pageMutationRevision(page), status: page.lifecycle })
        }
        const source = read(args.targetId)
        if (args.action === 'copy') {
          const project = source.page.project
          const copy = await registry.createPage({ spaceId: context.spaceId, title: source.page.title,
            kind: source.page.kind === 'agent' ? 'content' : source.page.kind,
            bodyKind: source.page.bodyKind,
            mediaType: source.revision.mediaType, text: source.revision.text, blocks: source.revision.blocks,
            digest: source.revision.digest, blobId: source.revision.blobId, fileName: source.revision.fileName,
            byteSize: source.revision.byteSize, language: source.revision.language,
            externalUri: source.revision.externalUri, parentId: args.destination?.parentNodeId ?? null,
            sourcePageId: args.targetId, sourceRevisionId: source.revision.id, origin: 'copy', actorId: context.actorId,
            requestId: args.requestId, organizationRole: source.page.organizationRole,
            ...(project === undefined ? {} : { initialProject: { spaceId: context.spaceId, revision: 1, description: project.description,
              health: 'unknown' as const, leadPersonId: project.leadPersonId, memberPersonIds: project.memberPersonIds,
              agentBindings: project.agentBindings, resourceRefs: project.resourceRefs, status: 'active' as const, requests: [] } }),
          }, () => { authorize(); precondition() })
          authorize()
          await context.onOutput?.(copy.page.id, copy.revision.id)
          context.assertRead(copy.page.id, copy.revision.id)
          return json({ nodeId: copy.page.id, copiedFrom: args.targetId, revisionId: copy.revision.id,
            expectedRevision: pageMutationRevision(copy.page) })
        }
        if (args.action === 'link') {
          sameSpace(args.destination?.spaceId ?? context.spaceId)
          const targetId = required(args.destination?.parentNodeId, 'destination.parentNodeId')
          const target = read(targetId, args.reference?.revision)
          const reference = await registry.addReference({ fromPageId: args.targetId, fromSpaceId: context.spaceId,
            toPageId: targetId, toSpaceId: context.spaceId, kind: args.reference?.kind ?? 'cite', pin: target.revision.id,
            anchor: args.reference?.blockId ?? null, createdBy: context.actorId }, checks)
          return json({ nodeId: args.targetId, referenceId: reference.id, targetId, reference,
            expectedRevision: pageMutationRevision(needed(registry.getPage(args.targetId), 'reference source')) })
        }
        if (args.action === 'unlink') {
          const reference = relations(args.targetId).find(reference => reference.id === args.referenceId
            && reference.fromPageId === args.targetId)
          if (reference === undefined) throw new ContentCapabilityError('NOT_FOUND', 'the reference is unavailable on this content node')
          await registry.uncite(reference.id, context.actorId, checks)
          return json({ nodeId: args.targetId, referenceId: reference.id, removed: true,
            expectedRevision: pageMutationRevision(needed(registry.getPage(args.targetId), 'reference source')) })
        }
        const page = args.action === 'move'
          ? await registry.movePage(args.targetId, args.destination?.parentNodeId ?? null, null, context.actorId, checks)
          : args.action === 'trash' ? await registry.trashPage(args.targetId, checks) : await registry.untrashPage(args.targetId, checks)
        return json({ nodeId: page.id, revisionId: page.headRevisionId,
          expectedRevision: pageMutationRevision(page), status: page.lifecycle })
      }, precondition)
    },
  }
}
