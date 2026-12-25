/**
 * The `doc_template` kind: page templates every member of a Space can use. Any member creates one; its creator and the
 * Space owner or an admin change or delete it. Templates a member keeps to themselves are not stored here.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/templates
 */

import { randomUUID } from 'node:crypto'
import {
  EntityId, WorkspaceActionInvalid, pageAfterCursor,
  type ActionDefinition, type EntityFilter, type EntityPage, type EntityPatch, type EntityRefResolution, type InferObject,
  type KindAdapter, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { spaceActorId, type KnowledgePorts } from './ports.ts'
import { docTemplateSchema, type DocTemplateRecord } from './schema.ts'

/** Kind name of the Space template entity. */
export const DOC_TEMPLATE_KIND = 'doc_template'

const entityOf = (row: DocTemplateRecord): WorkspaceEntity => ({
  id: EntityId(row.id),
  rev: row.rev,
  title: row.title,
  body: row.body,
  isDefault: row.isDefault,
  used: row.used,
  createdBy: row.createdBy,
  updated: row.updatedAt,
  ...extrasOf(row),
})

/** The optional parts of a template as plain JSON, without the schema's absent keys. */
const extrasOf = (row: DocTemplateRecord): Record<string, JsonValue> =>
  JSON.parse(JSON.stringify({ meta: row.meta, db: row.db })) as Record<string, JsonValue>

const inSpace = (ports: KnowledgePorts, spaceId: string): DocTemplateRecord[] =>
  [...ports.domain.table('doc_template').entries()].map(([, row]) => row)
    .filter(row => row.spaceId === spaceId && row.deleted !== true)
    .sort((a, b) => a.createdAt - b.createdAt)

const cursorOf = (row: DocTemplateRecord): string => `${String(row.createdAt).padStart(16, '0')}:${row.id}`

const summarize = (title: string, id: string) =>
  ({ title, icon: 'doc', href: `orsus://${DOC_TEMPLATE_KIND}/${id}` })

function adapter(ports: KnowledgePorts): KindAdapter {
  return {
    descriptor: {
      summary: 'Page template shared with the Space.',
      searchableFields: ['title', 'body'],
      summarize: item => summarize(item['title'] as string, String(item.id)),
      resolveRef(query: string, actor: WorkspaceActor): EntityRefResolution {
        const lower = query.trim().toLowerCase()
        const row = inSpace(ports, actor.spaceId).find(item => item.id === query || item.title.toLowerCase() === lower)
        return row === undefined ? { status: 'none' } : { status: 'exact', id: EntityId(row.id), summary: summarize(row.title, row.id) }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      // Oldest first, as templates are offered; the cursor carries the same order, so a deleted row cannot restart a page.
      const rows = inSpace(ports, actor.spaceId).toSorted((a, b) => cursorOf(a).localeCompare(cursorOf(b)))
      const order = { cursorOf, isAfter: (row: DocTemplateRecord, cursor: string) => cursorOf(row).localeCompare(cursor) > 0 }
      return pageAfterCursor(rows, filter, order, entityOf)
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = ports.domain.table('doc_template').get(id)
      return row === undefined || row.spaceId !== actor.spaceId || row.deleted === true ? undefined : entityOf(row)
    },
  }
}

function own(ports: KnowledgePorts, id: string, actor: WorkspaceActor, deleted = false): DocTemplateRecord {
  const row = ports.domain.table('doc_template').get(id)
  if (row === undefined || row.spaceId !== actor.spaceId || (row.deleted === true) !== deleted) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
  return row
}

function assertManages(ports: KnowledgePorts, row: DocTemplateRecord, actor: WorkspaceActor): void {
  const me = spaceActorId(ports, actor)
  if (me === 'owner' || me === row.createdBy) return
  const role = ports.space.listMembers(actor.spaceId).find(member => member.principalId === me && member.status === 'active')?.role
  if (role !== 'owner' && role !== 'admin') throw new WorkspaceActionInvalid({ key: 'doc.template-forbidden' })
}

const patch = (row: DocTemplateRecord, op: 'put' | 'drop' = 'put'): EntityPatch =>
  ({ kind: DOC_TEMPLATE_KIND, id: EntityId(row.id), rev: op === 'put' ? row.rev : row.rev + 1, op })

const saveInputOf = (row: DocTemplateRecord) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  isDefault: row.isDefault,
  ...extrasOf(row),
})

/**
 * Register the `doc_template` kind and its actions.
 * @param workspace - workspace domain service.
 * @param ports - Host services.
 * @returns disposer of every registration.
 */
export function registerDocTemplates(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const sk = workspace.schemaKit
  const lockKeys = (_input: unknown, actor: WorkspaceActor): string[] => [`${DOC_TEMPLATE_KIND}:${actor.spaceId}`]
  const saveFields = {
    id: sk.optional(sk.string({ min: 1, description: 'Template to change; omit to create one.' })),
    expectedRev: sk.optional(sk.number({ int: true, min: 1, description: 'Revision the change was made from.' })),
    title: sk.string({ trim: true, min: 1, max: 300, aliases: ['name'], description: 'Template name.' }),
    body: sk.prose({ max: 2_000_000, description: 'Markdown a new page starts with.' }),
    isDefault: sk.optional(sk.boolean({ description: 'Preselect this template for new pages in the Space.' })),
    meta: sk.optional(sk.json({ description: 'Page properties a new page starts with; null removes them.' })),
    db: sk.optional(sk.json({ description: 'Views and property columns when the template is a database; null removes them.' })),
    nextDefault: sk.optional(sk.string({ min: 1, description: 'Template that becomes the default when this one is not the default.' })),
  }
  const saveInput = sk.object(saveFields, { description: 'Create or change a Space page template.' })
  type SaveInput = InferObject<typeof saveFields>
  const idFields = { id: sk.string({ min: 1, description: 'Template id.' }) }
  const idInput = sk.object(idFields, { description: 'Identify a Space template.' })
  type IdInput = InferObject<typeof idFields>
  const deleteFields = { ...idFields, nextDefault: saveFields.nextDefault }
  const deleteInput = sk.object(deleteFields, { description: 'Delete a Space template.' })
  type DeleteInput = InferObject<typeof deleteFields>
  /** The template that becomes the default again, when it still exists. */
  const redefaulted = (spaceId: string, id: string | undefined): DocTemplateRecord[] =>
    inSpace(ports, spaceId).filter(row => row.id === id).map(row => ({ ...row, isDefault: true, rev: row.rev + 1 }))

  const disposers = [
    workspace.registerKind(DOC_TEMPLATE_KIND, adapter(ports)),
    workspace.registerAction('saveDocTemplate', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_TEMPLATE_KIND,
      summary: 'Create or change a page template shared with the Space.',
      lockKeys,
      input: saveInput,
      plan(input, actor) {
        const before = input.id === undefined ? undefined : ports.domain.table('doc_template').get(input.id)
        if (before !== undefined) {
          assertManages(ports, own(ports, before.id, actor), actor)
          if (input.expectedRev !== undefined && input.expectedRev !== before.rev) {
            throw new WorkspaceActionInvalid({ key: 'knowledge.changed' })
          }
        }
        const title = input.title.trim()
        if (inSpace(ports, actor.spaceId).some(row => row.id !== input.id && row.title.toLowerCase() === title.toLowerCase())) {
          throw new WorkspaceActionInvalid({ key: 'doc.template-name-taken' })
        }
        const me = spaceActorId(ports, actor)
        const id = input.id ?? randomUUID()
        const parsed = docTemplateSchema.safeParse({
          id,
          spaceId: actor.spaceId,
          title,
          body: input.body,
          isDefault: input.isDefault ?? before?.isDefault ?? false,
          used: before?.used ?? 0,
          createdBy: before?.createdBy ?? me,
          updatedBy: me,
          createdAt: before?.createdAt ?? ports.now(),
          updatedAt: ports.now(),
          rev: (before?.rev ?? 0) + 1,
          meta: input.meta === undefined ? before?.meta : input.meta ?? undefined,
          db: input.db === undefined ? before?.db : input.db ?? undefined,
        })
        if (!parsed.success) throw new WorkspaceActionInvalid({ key: 'doc.template-invalid' })
        const next = parsed.data
        const previousDefault = next.isDefault
          ? inSpace(ports, actor.spaceId).find(row => row.id !== id && row.isDefault)?.id
          : undefined
        const restored: Record<string, string> = previousDefault === undefined ? {} : { nextDefault: previousDefault }
        return {
          target: { kind: DOC_TEMPLATE_KIND, id: EntityId(id), label: title },
          text: { key: 'doc.template-saved', params: { title } },
          async apply() {
            // One Space has at most one default template.
            const unset = next.isDefault
              ? inSpace(ports, actor.spaceId).filter(row => row.id !== id && row.isDefault)
                .map(row => ({ ...row, isDefault: false, rev: row.rev + 1 }))
              : redefaulted(actor.spaceId, input.nextDefault).filter(row => row.id !== id)
            await ports.domain.transaction((tx) => {
              for (const row of [...unset, next]) tx.table('doc_template').put(row.id, row)
            })
            return { value: { id }, patches: [...unset, next].map(row => patch(row)) }
          },
          inverse: () => before === undefined
            ? { action: 'deleteDocTemplate', input: { id, ...restored } }
            : { action: 'saveDocTemplate', input: { meta: null, db: null, ...saveInputOf(before), ...restored } },
        }
      },
    } satisfies ActionDefinition<SaveInput, { id: string }>),
    workspace.registerAction('deleteDocTemplate', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_TEMPLATE_KIND,
      summary: 'Delete a Space page template; pages made from it are not changed.',
      lockKeys,
      input: deleteInput,
      plan(input, actor) {
        const row = own(ports, input.id, actor)
        assertManages(ports, row, actor)
        return {
          target: { kind: DOC_TEMPLATE_KIND, id: EntityId(row.id), label: row.title },
          text: { key: 'doc.template-deleted', params: { title: row.title } },
          async apply() {
            const others = redefaulted(actor.spaceId, input.nextDefault).filter(other => other.id !== row.id)
            await ports.domain.transaction((tx) => {
              const table = tx.table('doc_template')
              table.put(row.id, { ...row, deleted: true, rev: row.rev + 1 })
              for (const other of others) table.put(other.id, other)
            })
            return { value: null, patches: [patch(row, 'drop'), ...others.map(other => patch(other))] }
          },
          inverse: () => ({ action: 'restoreDocTemplate', input: { id: row.id } }),
        }
      },
    } satisfies ActionDefinition<DeleteInput, null>),
    workspace.registerAction('restoreDocTemplate', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_TEMPLATE_KIND,
      summary: 'Restore a deleted Space page template as it was.',
      lockKeys,
      input: idInput,
      plan(input, actor) {
        const stored = own(ports, input.id, actor, true)
        assertManages(ports, stored, actor)
        const { deleted: _deleted, ...row } = stored
        const others = inSpace(ports, actor.spaceId)
        if (others.some(other => other.title.toLowerCase() === row.title.toLowerCase())) {
          throw new WorkspaceActionInvalid({ key: 'doc.template-name-taken' })
        }
        const next = { ...row, isDefault: row.isDefault && !others.some(other => other.isDefault), rev: row.rev + 1 }
        return {
          target: { kind: DOC_TEMPLATE_KIND, id: EntityId(row.id), label: row.title },
          text: { key: 'doc.template-saved', params: { title: row.title } },
          async apply() {
            await ports.domain.table('doc_template').put(next.id, next)
            return { value: null, patches: [patch(next)] }
          },
          inverse: () => ({ action: 'deleteDocTemplate', input: { id: row.id } }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('useDocTemplate', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_TEMPLATE_KIND,
      summary: 'Count one page created from a Space template.',
      lockKeys,
      input: idInput,
      plan(input, actor) {
        const row = own(ports, input.id, actor)
        return {
          target: { kind: DOC_TEMPLATE_KIND, id: EntityId(row.id), label: row.title },
          text: { key: 'doc.template-used', params: { title: row.title } },
          async apply() {
            const latest = own(ports, row.id, actor)
            const next = { ...latest, used: latest.used + 1, rev: latest.rev + 1 }
            await ports.domain.table('doc_template').put(next.id, next)
            return { value: null, patches: [patch(next)] }
          },
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
