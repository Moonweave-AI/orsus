/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `doc` kind: pages, databases, and folders of the Space ledger as the lab's `Doc`, and its actions.
 * Entities are projections of ledger pages; the ledger stays the owner of titles, parents, revisions, grants, and trash.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge/docs
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type ApplyOutcome, type EntityFilter, type EntityPage, type EntityPatch, type KindAdapter,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { canRead, guard, requireAction, type KnowledgePorts } from './ports.ts'

/** Kind name of the doc entity. */
export const DOC_KIND = 'doc'

type Page = NonNullable<ReturnType<KnowledgePorts['space']['getPage']>>

/**
 * Whether a ledger page is a doc: prose content, a folder, or a database. Tasks, agents, discussion uploads, and mounted
 * files belong to other kinds.
 * @param page - ledger page.
 * @returns true for a doc page that has not been purged.
 */
export function isDoc(page: Page): boolean {
  if (page.lifecycle === 'purged') return false
  if (page.kind === 'content') return page.bodyKind === 'prose' && (page.organizationRole === null || page.organizationRole === 'folder')
  return page.kind === 'organization' && (page.organizationRole === 'database' || page.organizationRole === 'folder')
}

/**
 * Revision of a doc: the ledger's last-update instant in milliseconds. Every field the doc projects, including trash
 * state, moves it.
 * @param page - ledger page.
 * @returns a positive integer.
 */
export function docRev(page: Page): number {
  return Math.max(1, Date.parse(page.updatedAt))
}

const docKind = (page: Page): 'page' | 'db' | 'folder' => page.organizationRole === 'database' ? 'db' : page.organizationRole === 'folder' ? 'folder' : 'page'

/** A doc refers to a file when its text contains `dsh-file:<file id>`, as a link target or a bare token. */
const FILE_REFERENCE = /dsh-file:([A-Za-z0-9-]+)/g

/**
 * Ids named by `dsh-file:` references in a doc's head text.
 * @param ports - Host services.
 * @param page - doc page.
 * @returns the referenced file ids, in order of first appearance and without duplicates.
 */
export function fileReferencesOf(ports: KnowledgePorts, page: Page): string[] {
  const text = ports.space.listRevisions(page.id).find(revision => revision.id === page.headRevisionId)?.text ?? ''
  return [...new Set([...text.matchAll(FILE_REFERENCE)].map(match => match[1]!))]
}

interface References {
  readonly tasks: Map<string, Set<string>>
  readonly docs: Map<string, Set<string>>
}

function referencesOf(ports: KnowledgePorts, actor: WorkspaceActor, only?: string): References {
  const tasks = new Map<string, Set<string>>()
  const docs = new Map<string, Set<string>>()
  const views = ports.space.listReferences(actor.spaceId, actor.id, only === undefined ? {} : { fromPageId: only })
  for (const view of views) {
    const target = ports.space.getPage(view.toPageId)
    if (target === undefined || target.lifecycle !== 'active') continue
    const bucket = target.kind === 'task' ? tasks : isDoc(target) ? docs : undefined
    if (bucket === undefined) continue
    const set = bucket.get(view.fromPageId) ?? new Set<string>()
    set.add(target.id)
    bucket.set(view.fromPageId, set)
  }
  return { tasks, docs }
}

function entity(ports: KnowledgePorts, page: Page, order: number, refs: References, withBody: boolean): WorkspaceEntity {
  const trash = ports.domain.table('doc_trash').get(page.id)
  const meta = ports.domain.table('doc_meta').get(page.id)
  const shares = ports.space.grantsFor(page.id).map(grant => ({
    who: grant.granteePrincipalId === '' ? grant.agentId : grant.granteePrincipalId,
    role: grant.level === 'edit' ? 'edit' as const : 'view' as const,
  }))
  const head = withBody ? ports.space.listRevisions(page.id).find(revision => revision.id === page.headRevisionId) : undefined
  return {
    id: EntityId(page.id),
    rev: Math.max(docRev(page), meta?.rev ?? 0),
    title: page.title,
    kind: docKind(page),
    parent: page.parentId,
    space: page.spaceId,
    order,
    fav: page.favorite,
    ...page.assigneeAgentId === null ? {} : { agent: page.assigneeAgentId },
    ...meta?.status === undefined ? {} : { status: meta.status },
    ...meta?.project === undefined ? {} : { project: meta.project },
    mentions: {
      tasks: [...refs.tasks.get(page.id) ?? []].toSorted(),
      files: fileReferencesOf(ports, page).filter((id) => {
        const file = ports.domain.table('file').get(id)
        return file !== undefined && file.spaceId === page.spaceId && file.trashed === undefined
      }).toSorted(),
      docs: [...refs.docs.get(page.id) ?? []].toSorted(),
    },
    updated: Date.parse(page.updatedAt),
    ...page.createdBy === null ? {} : { by: page.createdBy },
    ...page.icon === null ? {} : { icon: page.icon },
    shares,
    headRevisionId: page.headRevisionId,
    ...page.lifecycle === 'trashed'
      ? {
        trashed: true,
        ...page.trashedAt === null ? {} : { trashedAt: Date.parse(page.trashedAt) },
        ...trash === undefined ? {} : { trashedWith: trash.with, trashedBy: trash.by },
      }
      : {},
    ...head?.text == null ? {} : { body: head.text },
  }
}

/**
 * Pages of a Space that are docs and readable by the actor, with each page's rank among its siblings.
 * @param ports - Host services.
 * @param actor - viewer.
 * @returns readable doc pages with sibling ranks.
 */
function readable(ports: KnowledgePorts, actor: WorkspaceActor): { page: Page; order: number }[] {
  const pages = ports.space.listPages(actor.spaceId).filter(page => isDoc(page))
  const rank = new Map<string, number>()
  const byParent = Map.groupBy(pages, page => page.parentId ?? '')
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id)).forEach((page, index) => { rank.set(page.id, index) })
  }
  return pages.filter(page => canRead(ports, page.id, actor)).map(page => ({ page, order: rank.get(page.id) ?? 0 }))
}

function adapter(ports: KnowledgePorts): KindAdapter {
  return {
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const refs = referencesOf(ports, actor)
      const rows = readable(ports, actor).toSorted((a, b) => a.page.id.localeCompare(b.page.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.page.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return {
        items: page.map(row => entity(ports, row.page, row.order, refs, false)),
        nextCursor: last !== undefined && page.length < rest.length ? last.page.id : null,
      }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const page = ports.space.getPage(id)
      if (page === undefined || page.spaceId !== actor.spaceId || !isDoc(page) || !canRead(ports, page.id, actor)) return undefined
      const order = readable(ports, actor).find(row => row.page.id === id)?.order ?? 0
      return entity(ports, page, order, referencesOf(ports, actor, page.id), true)
    },
  }
}

const idInput = z.object({ id: z.string().min(1) })

/** Doc pages below `rootId` in the given lifecycle, parents before children. */
function subtreeOf(ports: KnowledgePorts, spaceId: string, rootId: string, lifecycle: 'active' | 'trashed'): Page[] {
  const pages = ports.space.listPages(spaceId).filter(page => isDoc(page))
  const out: Page[] = []
  const queue = [rootId]
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const page of pages) if (page.parentId === current && page.lifecycle === lifecycle) { out.push(page); queue.push(page.id) }
  }
  return out
}

function putPatch(ports: KnowledgePorts, id: string): EntityPatch {
  return { kind: DOC_KIND, id: EntityId(id), rev: docRev(ports.space.getPage(id)!), op: 'put' }
}

function ownDoc(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Page {
  const page = ports.space.getPage(id)
  if (page === undefined || page.spaceId !== actor.spaceId || !isDoc(page)) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
  return page
}

const createInput = z.object({
  title: z.string().trim().min(1).max(300),
  parent: z.string().min(1).nullable().optional(),
  kind: z.enum(['page', 'db', 'folder']).optional(),
  /** The Space is the actor's; the field is accepted so lab callers need no change. */
  space: z.string().optional(),
  requestId: z.string().min(1).optional(),
})
const renameInput = z.object({ id: z.string().min(1), title: z.string().trim().min(1).max(300) })
const moveInput = z.object({ id: z.string().min(1), parent: z.string().min(1).nullable() })
const iconInput = z.object({ id: z.string().min(1), icon: z.string().min(1).max(64).nullable() })
const shareInput = z.object({ doc: z.string().min(1), who: z.string().min(1), role: z.enum(['view', 'edit']) })
const unshareInput = z.object({ doc: z.string().min(1), who: z.string().min(1) })
const writeInput = z.object({ id: z.string().min(1), text: z.string().max(2_000_000), expectedHeadId: z.string().min(1).optional() })

const actionsOf = (role: 'view' | 'edit') => role === 'edit' ? ['read', 'comment', 'write'] as const : ['read', 'comment'] as const
const granteeOf = (grant: { granteePrincipalId: string; agentId: string }): string => grant.granteePrincipalId === '' ? grant.agentId : grant.granteePrincipalId

/**
 * Register the `doc` kind and its actions: `createDoc`, `renameDoc`, `moveDoc`, `deleteDoc`, `restoreDoc`, `setDocIcon`,
 * `shareDoc`, `unshareDoc`, `purgeDoc`, and `writeDoc`.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @returns one disposer that removes every registration.
 */
export function registerDocs(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const target = (page: Page) => ({ kind: DOC_KIND, id: EntityId(page.id), label: page.title })
  const putAll = (ids: readonly string[]): ApplyOutcome<null> => ({ value: null, patches: ids.map(id => putPatch(ports, id)) })
  const disposers = [
    workspace.registerKind(DOC_KIND, adapter(ports)),
    workspace.registerAction('createDoc', {
      authority: 'routine',
      input: createInput,
      plan(input, actor) {
        if (input.parent != null) ownDoc(ports, input.parent, actor)
        const kind = input.kind ?? 'page'
        const requestId = input.requestId ?? randomUUID()
        return {
          target: { kind: DOC_KIND, id: EntityId(requestId), label: input.title },
          text: { key: 'doc.created', params: { title: input.title } },
          async apply() {
            const created = await guard(() => ports.space.createPage({
              spaceId: actor.spaceId, title: input.title, parentId: input.parent ?? null, actorId: actor.id, requestId,
              kind: kind === 'page' ? 'content' : 'organization', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
              ...kind === 'page' ? {} : { organizationRole: kind === 'db' ? 'database' : 'folder' },
              ...kind === 'db' ? { databaseDefinition: { requestId, properties: [{ name: 'Name', type: 'text' as const }], viewName: 'Table' } } : {},
            }))
            return { value: { id: created.page.id }, patches: [putPatch(ports, created.page.id)] }
          },
          inverse: outcome => ({ action: 'deleteDoc', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, { id: string }>),
    workspace.registerAction('renameDoc', {
      authority: 'routine',
      input: renameInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(before),
          text: { key: 'doc.renamed', params: { from: before.title, to: input.title } },
          async apply() {
            await guard(() => ports.space.updatePage(input.id, { title: input.title }))
            return putAll([input.id])
          },
          inverse: () => ({ action: 'renameDoc', input: { id: input.id, title: before.title } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof renameInput>, null>),
    workspace.registerAction('moveDoc', {
      authority: 'routine',
      input: moveInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        if (input.parent !== null) ownDoc(ports, input.parent, actor)
        return {
          target: target(before),
          text: { key: 'doc.moved', params: { title: before.title } },
          async apply() {
            await guard(() => ports.space.movePage(input.id, input.parent, null, actor.id))
            return putAll([input.id])
          },
          inverse: () => ({ action: 'moveDoc', input: { id: input.id, parent: before.parentId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof moveInput>, null>),
    workspace.registerAction('setDocIcon', {
      authority: 'routine',
      input: iconInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(before),
          text: { key: 'doc.icon-changed', params: { title: before.title } },
          async apply() {
            await guard(() => ports.space.updatePage(input.id, { icon: input.icon }))
            return putAll([input.id])
          },
          inverse: () => ({ action: 'setDocIcon', input: { id: input.id, icon: before.icon } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof iconInput>, null>),
    workspace.registerAction('deleteDoc', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const root = ownDoc(ports, input.id, actor)
        if (root.lifecycle !== 'active') throw new WorkspaceActionInvalid({ key: 'doc.already-trashed' })
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(root),
          text: { key: 'doc.deleted', params: { title: root.title } },
          async apply() {
            const ids = [root.id, ...subtreeOf(ports, actor.spaceId, root.id, 'active').map(page => page.id)]
            for (const id of ids) await guard(() => ports.space.trashPage(id))
            await ports.domain.transaction((tx) => {
              for (const id of ids) tx.table('doc_trash').put(id, { pageId: id, spaceId: actor.spaceId, with: root.id, by: actor.id })
            })
            return putAll(ids)
          },
          inverse: () => ({ action: 'restoreDoc', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreDoc', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const root = ownDoc(ports, input.id, actor)
        if (root.lifecycle !== 'trashed') throw new WorkspaceActionInvalid({ key: 'doc.not-trashed' })
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(root),
          text: { key: 'doc.restored', params: { title: root.title } },
          async apply() {
            const members = ports.space.listPages(actor.spaceId).filter(page => isDoc(page) && page.lifecycle === 'trashed'
              && page.id !== root.id && ports.domain.table('doc_trash').get(page.id)?.with === root.id).map(page => page.id)
            const ids = [root.id, ...members]
            for (const id of ids) await guard(() => ports.space.untrashPage(id))
            await ports.domain.transaction((tx) => { for (const id of ids) tx.table('doc_trash').delete(id) })
            return putAll(ids)
          },
          inverse: () => ({ action: 'deleteDoc', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('shareDoc', {
      authority: 'sensitive',
      input: shareInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.doc, actor)
        requireAction(ports, input.doc, actor, 'share')
        const before = ports.space.grantsFor(input.doc).find(grant => granteeOf(grant) === input.who)
        return {
          target: target(doc),
          text: { key: 'doc.shared', params: { title: doc.title, who: input.who, role: input.role } },
          ask: { key: 'doc.share-ask', params: { title: doc.title, who: input.who, role: input.role } },
          async apply() {
            const request = { pageId: input.doc, granteePrincipalId: input.who, actions: actionsOf(input.role), expiresAt: null, actorId: actor.id }
            const preview = await guard(() => ports.space.share({ ...request, previewId: null }))
            if (preview !== null) await guard(() => ports.space.share({ ...request, previewId: preview }))
            return putAll([input.doc])
          },
          inverse: () => before === undefined
            ? { action: 'unshareDoc', input: { doc: input.doc, who: input.who } }
            : { action: 'shareDoc', input: { doc: input.doc, who: input.who, role: before.level === 'edit' ? 'edit' : 'view' } },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof shareInput>, null>),
    workspace.registerAction('unshareDoc', {
      authority: 'routine',
      input: unshareInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.doc, actor)
        requireAction(ports, input.doc, actor, 'share')
        const before = ports.space.grantsFor(input.doc).find(grant => granteeOf(grant) === input.who)
        if (before === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-shared' })
        return {
          target: target(doc),
          text: { key: 'doc.unshared', params: { title: doc.title, who: input.who } },
          async apply() {
            await guard(() => ports.space.revoke(input.doc, input.who))
            return putAll([input.doc])
          },
          inverse: () => ({ action: 'shareDoc', input: { doc: input.doc, who: input.who, role: before.level === 'edit' ? 'edit' : 'view' } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof unshareInput>, null>),
    workspace.registerAction('writeDoc', {
      authority: 'routine',
      input: writeInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const head = input.expectedHeadId ?? doc.headRevisionId
        const prior = ports.space.listRevisions(doc.id).find(revision => revision.id === doc.headRevisionId)?.text ?? null
        return {
          target: target(doc),
          text: { key: 'doc.written', params: { title: doc.title } },
          async apply() {
            const revision = await guard(() => ports.space.appendRevision(input.id, head, { text: input.text }, { authorPrincipalId: actor.id }))
            return { value: { id: input.id, headRevisionId: revision.id }, patches: [putPatch(ports, input.id)] }
          },
          inverse: outcome => prior === null ? undefined
            : { action: 'writeDoc', input: { id: input.id, text: prior, expectedHeadId: outcome.value.headRevisionId } },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof writeInput>, { id: string; headRevisionId: string }>),
    workspace.registerAction('purgeDoc', {
      authority: 'sensitive',
      input: idInput,
      plan(input, actor) {
        const root = ownDoc(ports, input.id, actor)
        if (root.lifecycle !== 'trashed') throw new WorkspaceActionInvalid({ key: 'doc.not-trashed' })
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(root),
          text: { key: 'doc.purged', params: { title: root.title } },
          ask: { key: 'doc.purge-ask', params: { title: root.title } },
          async apply() {
            const ids = ports.space.listPages(actor.spaceId).filter(page => isDoc(page) && page.lifecycle === 'trashed'
              && (page.id === root.id || ports.domain.table('doc_trash').get(page.id)?.with === root.id))
              .map(page => ({ id: page.id, rev: docRev(page) }))
            for (const { id } of ids) await guard(() => ports.space.deletePage(id))
            await ports.domain.transaction((tx) => { for (const { id } of ids) tx.table('doc_trash').delete(id) })
            return { value: null, patches: ids.map(({ id, rev }) => ({ kind: DOC_KIND, id: EntityId(id), rev: rev + 1, op: 'drop' as const })) }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('setDocMeta', {
      authority: 'routine',
      input: z.object({
        id: z.string().min(1),
        status: z.enum(['draft', 'active', 'archived']).nullable().optional(),
        project: z.string().min(1).nullable().optional(),
      }),
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const prior = ports.domain.table('doc_meta').get(doc.id)
        const nextStatus = input.status === undefined ? prior?.status : input.status ?? undefined
        const nextProject = input.project === undefined ? prior?.project : input.project ?? undefined
        const nextRev = Math.max(docRev(doc), prior?.rev ?? 0) + 1
        return {
          target: target(doc),
          text: { key: 'doc.meta-updated', params: { title: doc.title } },
          async apply() {
            await ports.domain.transaction((tx) => {
              tx.table('doc_meta').put(doc.id, {
                pageId: doc.id,
                spaceId: actor.spaceId,
                rev: nextRev,
                ...(nextStatus === undefined ? {} : { status: nextStatus }),
                ...(nextProject === undefined ? {} : { project: nextProject }),
              })
            })
            return { value: null, patches: [{ kind: DOC_KIND, id: EntityId(doc.id), rev: nextRev, op: 'put' as const }] }
          },
          inverse: () => ({
            action: 'setDocMeta',
            input: {
              id: doc.id,
              ...(input.status === undefined ? {} : { status: prior?.status ?? null }),
              ...(input.project === undefined ? {} : { project: prior?.project ?? null }),
            },
          }),
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
