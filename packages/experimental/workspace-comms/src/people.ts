/**
 * Thin read-only `person` kind. The people area owns the real `person` kind; until it registers one this adapter lets
 * the communication pages resolve a person id to a name and an active or retired state.
 * @module @moonweaveai/dsh-experimental-workspace-comms/people
 */

import {
  EntityId, type EntityFilter, type EntityPage, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { entityOf, isRetired, nameOf, pageOf, whereText, type CommsContext } from './core.ts'
import { PERSON_KIND } from './types.ts'

function personEntity(c: CommsContext, id: string, kind: 'human' | 'agent', viewer: WorkspaceActor): WorkspaceEntity {
  return entityOf(c, PERSON_KIND, id, {
    kind, name: nameOf(c, id), status: isRetired(c, id) ? 'retired' : 'active', self: viewer.id === id,
  })
}

function everyone(c: CommsContext, viewer: WorkspaceActor): WorkspaceEntity[] {
  const humans = c.registry.listMembers(viewer.spaceId).map(member => personEntity(c, member.principalId, 'human', viewer))
  const agents = c.residents.list().filter(resident => resident.charter.personaPage.spaceId === viewer.spaceId).map(resident => personEntity(c, resident.id, 'agent', viewer))
  return [...humans, ...agents]
}

/**
 * Register the thin `person` reader unless another package already owns the kind.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns a disposer; a no-op when the kind has an owner.
 */
export function registerPeople(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  try {
    return workspace.registerKind(PERSON_KIND, {
      list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
        const kind = whereText(filter, 'kind')
        return pageOf(everyone(c, viewer).filter(entity => kind === undefined || entity['kind'] === kind), filter)
      },
      get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
        return everyone(c, viewer).find(entity => entity.id === id)
      },
    })
  } catch {
    // Another area registered `person` first; its kind replaces this adapter.
    return () => {}
  }
}
