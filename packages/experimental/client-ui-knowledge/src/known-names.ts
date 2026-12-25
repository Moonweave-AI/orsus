/** Entity types of remembered names that match something the workspace already knows. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { active, entities } from './workspace-sources.ts'

const keyOf = (name: string): string => name.trim().toLowerCase()

/**
 * Look up remembered names among members, agents, projects, tasks, pages, and connectable apps. A name shared by
 * several of them takes the first type in that order; only what the member may see is used.
 * @param ctx - registered Space, agent, workspace and app services.
 * @param member - the member who reads the memories.
 * @param names - trimmed lower-case names without a type of their own.
 * @returns entity type by name; a name the workspace does not know is absent.
 */
export function knownNameTypes(
  ctx: Context, member: Pick<VerifiedSpaceMember, 'spaceId' | 'principalId'>, names: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const types = new Map<string, string>()
  const wanted = (name: unknown): name is string => typeof name === 'string' && names.has(keyOf(name)) && !types.has(keyOf(name))
  const know = (name: unknown, type: string): void => { if (wanted(name)) types.set(keyOf(name), type) }
  if (names.size === 0) return types
  const { spaceId, principalId } = member
  const space = ctx.spaceRegistry
  for (const each of space.listMembers(spaceId)) if (each.status === 'active') know(space.getPrincipal(each.principalId)?.displayName, 'person')
  for (const resident of ctx.residents.list()) {
    if (resident.state === 'active' && resident.charter.personaPage.spaceId === spaceId) {
      know(space.getPage(resident.charter.personaPage.pageId)?.title, 'agent')
      know(resident.name, 'agent')
    }
  }
  const domain = ctx.get('workspaceDomain')
  const kinds = new Set(domain?.listKinds())
  const actor: WorkspaceActor = { kind: 'human', spaceId, id: principalId }
  if (domain !== undefined && kinds.has('project')) {
    for (const row of entities(domain, actor, 'project')) if (active(row, spaceId)) know(row['name'], 'project')
  }
  for (const project of space.listProjects(spaceId, principalId)) know(project.title, 'project')
  if (domain !== undefined && kinds.has('task')) {
    for (const row of entities(domain, actor, 'task')) if (active(row, spaceId)) know(row['title'], 'task')
  }
  // Checking who may read a page is the costly part, so only pages with a wanted title are checked.
  const pages = space.listPages(spaceId).filter(page => page.lifecycle === 'active' && wanted(page.title))
  if (pages.length > 0) {
    const readable = new Set(space.ordinaryNavigationPageIds(spaceId, principalId))
    for (const page of pages) if (readable.has(page.id)) know(page.title, page.kind === 'task' ? 'task' : 'document')
  }
  const integrations = ctx.get('integrations')
  if (integrations !== undefined) for (const app of [...integrations.apps(), ...integrations.catalogue()]) know(app.name, 'technology')
  return types
}
