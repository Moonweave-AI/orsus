/**
 * The `label` entity kind and its `label.create`, `label.rename`, `label.recolor`, and `label.delete` actions: the worked example of a
 * kind owner on the workspace domain. Product areas register their own kinds the same way.
 * @module @moonweaveai/dsh-experimental-workspace-domain/labels
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { ActionDefinition, ApplyOutcome, WorkspaceDomainService } from './definition.ts'
import { WorkspaceActionInvalid } from './errors.ts'
import type { LabelRecord, workspaceDomainSpec } from './schema.ts'
import { EntityId, type EntityFilter, type EntityPage, type WorkspaceActor, type WorkspaceEntity } from './types.ts'

/** Kind name of the example entity. */
export const LABEL_KIND = 'label'

type LabelDomain = Domain<typeof workspaceDomainSpec>

const createInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(60),
  color: z.string().min(1).max(32).optional(),
  /** Revision of a restored label; the inverse of a delete sets it past the removal, so a later undo cannot mistake it for the original. */
  rev: z.number().int().positive().optional(),
})
const renameInput = z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(60) })
const recolorInput = z.object({
  id: z.string().min(1),
  /** `null` clears the color. */
  color: z.string().min(1).max(32).nullable() })
const deleteInput = z.object({ id: z.string().min(1) })
const mergeInput = z.object({ from: z.string().min(1), into: z.string().min(1) })

function entityOf(label: LabelRecord): WorkspaceEntity {
  return { id: EntityId(label.id), rev: label.rev, name: label.name, ...label.color === undefined ? {} : { color: label.color } }
}

function ownLabel(domain: LabelDomain, id: string, actor: WorkspaceActor): LabelRecord {
  const label = domain.table('label').get(id)
  if (label === undefined || label.spaceId !== actor.spaceId) throw new WorkspaceActionInvalid({ key: 'label.not-found' })
  return label
}

/** Store `next` if the label still has the planned revision; a concurrent write becomes an `invalid` result instead of a lost update. */
async function store(domain: LabelDomain, planned: LabelRecord | undefined, next: LabelRecord): Promise<ApplyOutcome<WorkspaceEntity>> {
  const stored = await domain.transaction((tx) => {
    if (tx.table('label').get(next.id)?.rev !== planned?.rev) return false
    tx.table('label').put(next.id, next)
    return true
  })
  if (!stored) throw new WorkspaceActionInvalid({ key: 'label.changed' })
  return { value: entityOf(next), patches: [{ kind: LABEL_KIND, id: EntityId(next.id), rev: next.rev, op: 'put' }] }
}

/** Delete `planned` if it still has its planned revision. The removal carries the next revision, so an undo can tell later writes apart. */
async function remove(domain: LabelDomain, planned: LabelRecord): Promise<ApplyOutcome<WorkspaceEntity>> {
  const removed = await domain.transaction(tx => tx.table('label').get(planned.id)?.rev === planned.rev && tx.table('label').delete(planned.id))
  if (!removed) throw new WorkspaceActionInvalid({ key: 'label.changed' })
  return { value: entityOf(planned), patches: [{ kind: LABEL_KIND, id: EntityId(planned.id), rev: planned.rev + 1, op: 'drop' }] }
}

/**
 * Register the `label` kind and its actions (both the `label.*` names and the design lab's camelCase names, plus `mergeLabel`).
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
      if (domain.table('label').get(id) !== undefined) throw new WorkspaceActionInvalid({ key: 'label.exists' })
      const label: LabelRecord = {
        id,
        spaceId: actor.spaceId,
        name: input.name,
        rev: input.rev ?? 1,
        ...input.color === undefined ? {} : { color: input.color },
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
      return {
        target: { kind: LABEL_KIND, id: EntityId(before.id), label: before.name },
        text: { key: 'label.recolored', params: { name: before.name } },
        apply: () => {
          const { color: _color, ...bare } = before
          return store(domain, before, { ...bare, ...input.color === null ? {} : { color: input.color }, rev: before.rev + 1 })
        },
        inverse: () => ({ action: 'label.recolor', input: { id: before.id, color: before.color ?? null } }),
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
        inverse: () => ({ action: 'label.create', input: { id: before.id, name: before.name, rev: before.rev + 2, ...before.color === undefined ? {} : { color: before.color } } }),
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
          input: { id: source.id, name: source.name, rev: source.rev + 2, ...source.color === undefined ? {} : { color: source.color } },
        }),
      }
    },
  }
  const disposers = [
    workspace.registerKind(LABEL_KIND, {
      list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
        const name = filter.where?.['name']
        const rows = [...domain.table('label').entries()].map(([, label]) => label)
          .filter(label => label.spaceId === actor.spaceId && (name === undefined || label.name === name))
          .toSorted((a, b) => a.id.localeCompare(b.id))
        const after = filter.cursor
        const rest = after === undefined ? rows : rows.filter(label => label.id > after)
        const page = rest.slice(0, filter.limit ?? rest.length)
        const last = page.at(-1)
        return { items: page.map(entityOf), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
      },
      get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
        const label = domain.table('label').get(id)
        return label?.spaceId === actor.spaceId ? entityOf(label) : undefined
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
