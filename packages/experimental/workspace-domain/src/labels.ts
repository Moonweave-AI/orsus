/**
 * The `label` entity kind and its `label.create`, `label.rename`, `label.recolor`, and `label.delete` actions: the worked example of a
 * kind owner on the workspace domain. Product areas register their own kinds the same way.
 * @module @moonweaveai/orsus-experimental-workspace-domain/labels
 */

import { randomUUID } from 'node:crypto'
import { formatEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import { z } from 'zod'
import { scopedKey, type Domain } from '@moonweaveai/orsus-storage-domain'
import { pageAfterCursor } from './cursor-page.ts'
import type { ActionDefinition, ApplyOutcome, WorkspaceDomainService } from './definition.ts'
import { WorkspaceActionInvalid } from './errors.ts'
import type { LabelRecord, workspaceDomainSpec } from './schema.ts'
import { EntityId, type EntityFilter, type EntityPage, type WorkspaceActor, type WorkspaceEntity } from './types.ts'

/** Kind name of the example entity. */
export const LABEL_KIND = 'label'

type LabelDomain = Domain<typeof workspaceDomainSpec>

const hueSchema = z.union([z.number(), z.string().min(1).max(32)])

const createInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(60),
  color: z.string().min(1).max(32).optional(),
  hue: hueSchema.optional(),
  /** Revision of a restored label; the inverse of a delete sets it past the removal, so a later undo cannot mistake it for the original. */
  rev: z.number().int().positive().optional(),
  /** Creation time of a restored label, which returns to its place in the list. */
  createdAt: z.number().int().nonnegative().optional(),
})
const renameInput = z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(60) })
const recolorInput = z.object({
  id: z.string().min(1),
  /** `null` clears the color. */
  color: z.string().min(1).max(32).nullable().optional(),
  /** `null` clears the hue. */
  hue: hueSchema.nullable().optional(),
}).refine(value => value.color !== undefined || value.hue !== undefined, { message: 'color or hue is required' })
const deleteInput = z.object({ id: z.string().min(1) })
const mergeInput = z.object({ from: z.string().min(1), into: z.string().min(1) })

function entityOf(label: LabelRecord): WorkspaceEntity {
  const hue = label.hue ?? label.color
  const color = label.color ?? (label.hue === undefined ? undefined : String(label.hue))
  return {
    id: EntityId(label.id),
    rev: label.rev,
    name: label.name,
    ...color === undefined ? {} : { color },
    ...hue === undefined ? {} : { hue },
  }
}

/** Labels of a Space in creation order; labels without a creation time come first, by id. */
function inOrder(domain: LabelDomain, spaceId: string): LabelRecord[] {
  return [...domain.table('label').entries()].map(([, label]) => label).filter(label => label.spaceId === spaceId)
    .toSorted((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id))
}

/** List position of a label, as the page cursor. */
const cursorOf = (label: LabelRecord): string => JSON.stringify([label.createdAt ?? 0, label.id])

/** Whether `label` follows the position a cursor names. The label at that position may be gone. */
function isAfter(label: LabelRecord, cursor: string): boolean {
  const [at, id] = JSON.parse(cursor) as [number, string]
  return (label.createdAt ?? 0) > at || ((label.createdAt ?? 0) === at && label.id.localeCompare(id) > 0)
}

function nameTaken(domain: LabelDomain, spaceId: string, candidate: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return [...domain.table('label').entries()]
    .some(([, label]) => label.spaceId === spaceId && label.id !== except && label.name.trim().toLowerCase() === wanted)
}

function getLabel(domain: LabelDomain, spaceId: string, id: string): LabelRecord | undefined {
  const table = domain.table('label')
  const scoped = table.get(scopedKey(spaceId, id))
  if (scoped !== undefined) return scoped
  const legacy = table.get(id)
  return legacy?.spaceId === spaceId ? legacy : undefined
}

function ownLabel(domain: LabelDomain, id: string, actor: WorkspaceActor): LabelRecord {
  const label = getLabel(domain, actor.spaceId, id)
  if (label === undefined) throw new WorkspaceActionInvalid({ key: 'label.not-found' })
  return label
}

/** Store `next` if the label still has the planned revision; a concurrent write becomes an `invalid` result instead of a lost update. */
async function store(domain: LabelDomain, planned: LabelRecord | undefined, next: LabelRecord): Promise<ApplyOutcome<WorkspaceEntity>> {
  const key = scopedKey(next.spaceId, next.id)
  const stored = await domain.transaction((tx) => {
    const table = tx.table('label')
    const scoped = table.get(key)
    const legacy = scoped === undefined ? table.get(next.id) : undefined
    const current = scoped ?? (legacy?.spaceId === next.spaceId ? legacy : undefined)
    if (current?.rev !== planned?.rev) return false
    if (legacy !== undefined && legacy.spaceId === next.spaceId) table.delete(next.id)
    table.put(key, next)
    return true
  })
  if (!stored) throw new WorkspaceActionInvalid({ key: 'label.changed' })
  return { value: entityOf(next), patches: [{ kind: LABEL_KIND, id: EntityId(next.id), rev: next.rev, op: 'put' }] }
}

/** Delete `planned` if it still has its planned revision. The removal carries the next revision, so an undo can tell later writes apart. */
async function remove(domain: LabelDomain, planned: LabelRecord): Promise<ApplyOutcome<WorkspaceEntity>> {
  const key = scopedKey(planned.spaceId, planned.id)
  const removed = await domain.transaction((tx) => {
    const table = tx.table('label')
    const scoped = table.get(key)
    if (scoped !== undefined) return scoped.rev === planned.rev && table.delete(key)
    const legacy = table.get(planned.id)
    return legacy?.spaceId === planned.spaceId && legacy.rev === planned.rev && table.delete(planned.id)
  })
  if (!removed) throw new WorkspaceActionInvalid({ key: 'label.changed' })
  return { value: entityOf(planned), patches: [{ kind: LABEL_KIND, id: EntityId(planned.id), rev: planned.rev + 1, op: 'drop' }] }
}

/**
 * Register the `label` kind and its actions (both the `label.*` names and camelCase aliases, plus `mergeLabel`).
 * @param workspace - the domain to register with.
 * @param domain - the open workspace storage domain.
 * @returns one disposer that removes every registration.
 */
export function registerLabels(workspace: WorkspaceDomainService, domain: LabelDomain): () => void {
  const createDef: ActionDefinition<z.infer<typeof createInput>, WorkspaceEntity> = {
    authority: 'routine',
    input: createInput,
    plan(input, actor) {
      const id = input.id ?? randomUUID()
      if (getLabel(domain, actor.spaceId, id) !== undefined) throw new WorkspaceActionInvalid({ key: 'label.exists' })
      if (nameTaken(domain, actor.spaceId, input.name)) throw new WorkspaceActionInvalid({ key: 'label.name-taken', params: { name: input.name } })
      const hue = input.hue ?? input.color
      const color = input.color ?? (input.hue === undefined ? undefined : String(input.hue))
      const label: LabelRecord = {
        id,
        spaceId: actor.spaceId,
        name: input.name,
        rev: input.rev ?? 1,
        createdAt: input.createdAt ?? Math.max(Date.now(), (inOrder(domain, actor.spaceId).at(-1)?.createdAt ?? 0) + 1),
        ...color === undefined ? {} : { color },
        ...hue === undefined ? {} : { hue },
      }
      return {
        target: { kind: LABEL_KIND, id: EntityId(id), label: input.name },
        text: { key: 'label.created', params: { name: input.name } },
        apply: () => store(domain, undefined, label),
        inverse: () => ({ action: 'label.delete', input: { id } }),
      }
    },
  }
  const renameDef: ActionDefinition<z.infer<typeof renameInput>, WorkspaceEntity> = {
    authority: 'routine',
    input: renameInput,
    plan(input, actor) {
      const before = ownLabel(domain, input.id, actor)
      if (nameTaken(domain, actor.spaceId, input.name, before.id)) throw new WorkspaceActionInvalid({ key: 'label.name-taken', params: { name: input.name } })
      return {
        target: { kind: LABEL_KIND, id: EntityId(before.id), label: input.name },
        text: { key: 'label.renamed', params: { from: before.name, to: input.name } },
        apply: () => store(domain, before, { ...before, name: input.name, rev: before.rev + 1 }),
        inverse: () => ({ action: 'label.rename', input: { id: before.id, name: before.name } }),
      }
    },
  }
  const recolorDef: ActionDefinition<z.infer<typeof recolorInput>, WorkspaceEntity> = {
    authority: 'routine',
    input: recolorInput,
    plan(input, actor) {
      const before = ownLabel(domain, input.id, actor)
      const clearing = input.color === null || input.hue === null
      const nextHue = clearing ? undefined : (input.hue ?? input.color ?? undefined)
      const nextColor = clearing ? undefined : (input.color ?? (input.hue === undefined ? undefined : String(input.hue)))
      return {
        target: { kind: LABEL_KIND, id: EntityId(before.id), label: before.name },
        text: { key: 'label.recolored', params: { name: before.name } },
        apply: () => {
          const { color: _color, hue: _hue, ...bare } = before
          return store(domain, before, {
            ...bare,
            ...nextColor === undefined ? {} : { color: nextColor },
            ...nextHue === undefined ? {} : { hue: nextHue },
            rev: before.rev + 1,
          })
        },
        inverse: () => ({
          action: 'label.recolor',
          input: {
            id: before.id,
            color: before.color ?? null,
            ...before.hue === undefined ? {} : { hue: before.hue },
          },
        }),
      }
    },
  }
  const deleteDef: ActionDefinition<z.infer<typeof deleteInput>, WorkspaceEntity> = {
    authority: 'routine',
    input: deleteInput,
    plan(input, actor) {
      const before = ownLabel(domain, input.id, actor)
      return {
        target: { kind: LABEL_KIND, id: EntityId(before.id), label: before.name },
        text: { key: 'label.deleted', params: { name: before.name } },
        apply: () => remove(domain, before),
        inverse: () => ({
          action: 'label.create',
          input: {
            id: before.id, name: before.name, rev: before.rev + 2,
            ...before.color === undefined ? {} : { color: before.color },
            ...before.hue === undefined ? {} : { hue: before.hue },
            createdAt: before.createdAt ?? 0,
          },
        }),
      }
    },
  }
  const mergeDef: ActionDefinition<z.infer<typeof mergeInput>, WorkspaceEntity> = {
    authority: 'routine',
    input: mergeInput,
    plan(input, actor) {
      const source = ownLabel(domain, input.from, actor)
      const target = ownLabel(domain, input.into, actor)
      if (source.id === target.id) throw new WorkspaceActionInvalid({ key: 'label.merge-self' })
      return {
        target: { kind: LABEL_KIND, id: EntityId(target.id), label: target.name },
        text: { key: 'label.merged', params: { from: source.name, into: target.name } },
        apply: async () => {
          const removed = await remove(domain, source)
          return { value: entityOf(target), patches: removed.patches }
        },
        inverse: () => ({
          action: 'label.create',
          input: {
            id: source.id, name: source.name, rev: source.rev + 2,
            ...source.color === undefined ? {} : { color: source.color },
            ...source.hue === undefined ? {} : { hue: source.hue },
            createdAt: source.createdAt ?? 0,
          },
        }),
      }
    },
  }
  const disposers = [
    workspace.registerKind(LABEL_KIND, {
      descriptor: {
        summary: 'Space tag/label used to categorize tasks, docs, and projects.',
        searchableFields: ['name', 'color'],
        summarize(entity) {
          const title = typeof entity['name'] === 'string' && entity['name'].trim() !== '' ? entity['name'].trim() : 'Label'
          return {
            title,
            ...(typeof entity['color'] === 'string' ? { badge: entity['color'] } : {}),
            icon: 'label',
            href: formatEntityUri({ kind: LABEL_KIND, id: String(entity.id) }),
          }
        },
      },
      list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
        const name = filter.where?.['name']
        const rows = inOrder(domain, actor.spaceId).filter(label => name === undefined || label.name === name)
        return pageAfterCursor(rows, filter, { cursorOf, isAfter }, entityOf)
      },
      get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
        const label = getLabel(domain, actor.spaceId, id)
        return label === undefined ? undefined : entityOf(label)
      },
    }),
    workspace.registerAction('label.create', createDef),
    workspace.registerAction('label.rename', renameDef),
    workspace.registerAction('label.recolor', recolorDef),
    workspace.registerAction('label.delete', deleteDef),
    workspace.registerAction('createLabel', createDef),
    workspace.registerAction('renameLabel', renameDef),
    workspace.registerAction('recolorLabel', recolorDef),
    workspace.registerAction('deleteLabel', deleteDef),
    workspace.registerAction('mergeLabel', mergeDef),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
