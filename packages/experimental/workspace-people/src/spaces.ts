/**
 * The `space` kind over the Space registry, with the space actions.
 * @module @moonweaveai/dsh-experimental-workspace-people/spaces
 */

import { z } from 'zod'
import {
  EntityId, type ActionDefinition, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { SPACE_KIND, invalid, putPatch, translate, type PeopleContext, type PeopleEnv } from './support.ts'

const name = z.string().trim().min(1).max(60)
const createSpaceInput = z.object({ name })
const renameSpaceInput = z.object({ id: z.string().min(1), name })
const spaceRefInput = z.object({ id: z.string().min(1) })

type StoredSpace = NonNullable<ReturnType<PeopleContext['spaceRegistry']['getSpace']>>

function spaceEntity(ctx: PeopleContext, space: StoredSpace): WorkspaceEntity {
  return {
    id: EntityId(space.id),
    rev: space.revision,
    name: space.title,
    status: space.deleted === null || space.deleted === undefined ? 'active' : 'trashed',
    archived: space.archived,
    members: ctx.spaceRegistry.listMembers(space.id).length,
  }
}

/** The role the actor holds in a Space, or undefined for a non-member. */
function roleIn(ctx: PeopleContext, spaceId: string, actor: WorkspaceActor): string | undefined {
  return ctx.spaceRegistry.listMembers(spaceId).find(row => row.principalId === actor.id)?.role
}

function visible(ctx: PeopleContext, actor: WorkspaceActor, id: string): StoredSpace | undefined {
  const space = ctx.spaceRegistry.getSpace(id)
  return space !== undefined && roleIn(ctx, id, actor) !== undefined ? space : undefined
}

function managed(ctx: PeopleContext, actor: WorkspaceActor, id: string): StoredSpace {
  const space = visible(ctx, actor, id)
  if (space === undefined) throw invalid('space.not-found', { id })
  const role = roleIn(ctx, id, actor)
  if (actor.kind === 'human' && role !== 'owner' && role !== 'admin') throw invalid('people.manager-only')
  return space
}

function nameTaken(ctx: PeopleContext, candidate: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return ctx.spaceRegistry.listSpaces()
    .some(space => space.id !== except && space.deleted == null && space.title.trim().toLowerCase() === wanted)
}

function outcome(ctx: PeopleContext, id: string) {
  // The Space was just created, renamed, or restored, so the registry still holds it.
  const space = ctx.spaceRegistry.getSpace(id) as StoredSpace
  return { value: id, patches: [putPatch(SPACE_KIND, spaceEntity(ctx, space))] }
}

function registerSpaceActions({ ctx }: PeopleEnv): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const target = (space: StoredSpace, label = space.title) => ({ kind: SPACE_KIND, id: EntityId(space.id), label })
  return [
    workspace.registerAction('createSpace', {
      authority: 'routine', actionClass: 'workforce', input: createSpaceInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw invalid('people.human-only')
        if (nameTaken(ctx, input.name)) throw invalid('space.name-taken', { name: input.name })
        const minted = { id: input.name }
        return {
          // The id is minted by the registry; the activity row is written after apply and reads it here.
          get target() { return { kind: SPACE_KIND, id: EntityId(minted.id), label: input.name } },
          text: { key: 'people.space-created', params: { name: input.name } },
          async apply() {
            const space = await translate(() => ctx.spaceRegistry.createSpace(input.name, null, actor.id))
            minted.id = space.id
            await translate(() => ctx.spaceRegistry.setMember(space.id, actor.id, 'owner'))
            return outcome(ctx, space.id)
          },
          inverse: () => ({ action: 'deleteSpace', input: { id: minted.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createSpaceInput>>),
    workspace.registerAction('renameSpace', {
      authority: 'routine', actionClass: 'workforce', input: renameSpaceInput,
      plan(input, actor) {
        const before = managed(ctx, actor, input.id)
        if (nameTaken(ctx, input.name, before.id)) throw invalid('space.name-taken', { name: input.name })
        return {
          target: target(before, input.name),
          text: { key: 'people.space-renamed', params: { from: before.title, to: input.name } },
          async apply() {
            await translate(() => ctx.spaceRegistry.renameSpace(before.id, input.name, { expectedRevision: before.revision }))
            return outcome(ctx, before.id)
          },
          inverse: () => ({ action: 'renameSpace', input: { id: before.id, name: before.title } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof renameSpaceInput>>),
    workspace.registerAction('deleteSpace', {
      authority: 'sensitive', actionClass: 'workforce', input: spaceRefInput,
      plan(input, actor) {
        const before = managed(ctx, actor, input.id)
        if (before.deleted != null) throw invalid('space.already-deleted', { name: before.title })
        if (before.id === actor.spaceId) throw invalid('space.current', { name: before.title })
        return {
          target: target(before),
          text: { key: 'people.space-deleted', params: { name: before.title } },
          ask: { key: 'people.space-delete-ask', params: { name: before.title } },
          consequence: { key: 'people.space-delete-consequence' },
          async apply() {
            await translate(() => ctx.spaceRegistry.setDeleted(before.id, true))
            return outcome(ctx, before.id)
          },
          inverse: () => ({ action: 'restoreSpace', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof spaceRefInput>>),
    workspace.registerAction('restoreSpace', {
      authority: 'routine', actionClass: 'workforce', input: spaceRefInput,
      plan(input, actor) {
        const before = managed(ctx, actor, input.id)
        if (before.deleted == null) throw invalid('space.not-deleted', { name: before.title })
        return {
          target: target(before),
          text: { key: 'people.space-restored', params: { name: before.title } },
          async apply() {
            await translate(() => ctx.spaceRegistry.setDeleted(before.id, false))
            return outcome(ctx, before.id)
          },
          inverse: () => ({ action: 'deleteSpace', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof spaceRefInput>>),
  ]
}

/**
 * Register the `space` kind and its actions.
 * @param env - services and revision counters.
 * @returns one disposer that removes every registration.
 */
export function registerSpaces(env: PeopleEnv): () => void {
  const { ctx } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(SPACE_KIND, {
      list(filter, actor) {
        const rows = ctx.spaceRegistry.listSpaces().filter(space => roleIn(ctx, space.id, actor) !== undefined)
          .map(space => spaceEntity(ctx, space)).toSorted((a, b) => a.id.localeCompare(b.id))
        const rest = filter.cursor === undefined ? rows : rows.filter(row => row.id > (filter.cursor as string))
        const items = rest.slice(0, filter.limit ?? rest.length)
        const last = items.at(-1)
        return { items, nextCursor: last !== undefined && items.length < rest.length ? last.id : null }
      },
      get: (id, actor) => {
        const space = visible(ctx, actor, id)
        return space === undefined ? undefined : spaceEntity(ctx, space)
      },
    }),
    ...registerSpaceActions(env),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
