/** Explicit Teams discussion references reuse the normal composer and its permission-checked codec. */
import type { RemoteResult } from '@moonweaveai/cantilune-typert-protocol'
import type { SessionInput } from '@moonweaveai/cantilune-client-ui-conversation/client'
import { contentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { teamTasks } from '@moonweaveai/cantilune-space/types'
import { contentReferenceMention } from './conversation-references.ts'
import type { TeamAssistantSelection } from './SpaceTeamContext.tsx'
import type { SpaceScreen } from './store.ts'

/** Current authorized object offered for an explicit addition to a user message. */
export interface TeamCollaborationContext {
  readonly spaceId: string
  readonly actorId: string
  readonly pageId: string
  readonly title: string
  readonly type: 'project' | 'task' | 'page'
  readonly mode: 'follow' | 'pinned'
}

/**
 * Resolve the same independent project/task selection and collaboration pin as the workbench.
 * @param screen - current person's authorized space snapshot and retained viewing choices.
 * @returns the accessible discussion object, or null while it is absent or unavailable.
 */
export function teamCollaborationContext(screen: SpaceScreen): TeamCollaborationContext | null {
  if (screen.spaceId === null || screen.snapshot === null) return null
  const actorId = screen.actorId ?? 'owner'
  const selection = screen.teamWorkbenches?.[JSON.stringify([screen.spaceId, actorId])]
  const projects = screen.snapshot.projects.filter(project => selection?.showArchived === true || project.status === 'active')
  const project = projects.find(item => item.projectId === selection?.projectId) ?? projects[0]
  const filter = screen.snapshot.projects.find(item => item.projectId === selection?.taskProjectFilterId)
  const tasks = teamTasks(screen.snapshot, new Date().toISOString(), true)
    .filter(task => filter === undefined || filter.taskIds.includes(task.id))
  const task = tasks.find(item => item.id === selection?.taskId) ?? tasks.find(item => item.group !== 'history') ?? tasks[0]
  const focus = selection?.aiBinding.mode === 'pinned' ? selection.aiBinding
    : selection?.mode !== 'tasks' && project !== undefined ? { type: 'project' as const, id: project.projectId }
      : task === undefined ? null : { type: 'task' as const, id: task.id }
  if (focus === null) return null
  const page = screen.snapshot.pages.find(item => item.id === focus.id && item.lifecycle === 'active')
  if (page === undefined) return null
  return { spaceId: screen.spaceId, actorId, pageId: page.id, title: page.title, type: focus.type,
    mode: selection?.aiBinding.mode ?? 'follow' }
}

/**
 * Append a visible workspace chip without replacing authored text or sending a message.
 * @param input - the selected retained Session's existing composer.
 * @param context - discussion object selected under the current person's authority.
 * @returns whether the reference is present; false while the composer cannot accept an edit.
 */
export function insertTeamCollaborationReference(input: SessionInput, context: TeamCollaborationContext): boolean {
  const state = input.state.getSnapshot()
  if (state.phase !== 'plain') return false
  const url = contentReferenceLink({ type: 'page', spaceId: context.spaceId, pageId: context.pageId })
  if (state.occurrences.some(item => item.source === 'workspace-content' && item.ref === url)) return true
  return input.insertReference({ source: 'workspace-content', ref: url, label: context.title, appearance: 'file',
    clipboardText: contentReferenceMention(context.title, url) },
  { start: state.draft.length, end: state.draft.length, draftRev: state.draftRev })
}

/** Product location metadata selected for an ordinary owner conversation. */
export interface ConversationContextLocation {
  readonly spaceId: string
  readonly projectId: string | null
  readonly pageId: string | null
}

/**
 * Resolve a visible page or the Teams following/pinned object without reading its body.
 * @param screen - current authorized space catalog and retained navigation.
 * @param surface - visible product surface owning the selection.
 * @returns exact location identifiers, or null before the space is readable.
 */
export function conversationContextLocation(screen: SpaceScreen, surface: 'space' | 'teams'): ConversationContextLocation | null {
  if (screen.spaceId === null || screen.snapshot === null || screen.status !== 'ready') return null
  const focus = surface === 'teams' ? teamCollaborationContext(screen) : null
  const workbench = screen.teamWorkbenches?.[JSON.stringify([screen.spaceId, screen.actorId ?? 'owner'])]
  if (surface === 'teams' && workbench?.aiBinding.mode === 'pinned' && focus === null) return null
  const destination = screen.contentNavigation?.destination ?? 'page'
  const selectedId = surface === 'teams' ? focus?.pageId ?? null : destination === 'page' ? screen.pageId : null
  const pages = screen.snapshot.pages
  const selected = pages.find(page => page.id === selectedId && page.lifecycle === 'active')
  let projectId: string | null = null
  let cursor = selected
  const seen = new Set<string>()
  while (cursor !== undefined && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    if (cursor.organizationRole === 'project') { projectId = cursor.id; break }
    const primary = screen.snapshot.taskRelations.find(item => item.taskPageId === cursor?.id)?.primaryProjectId
    if (primary != null && screen.snapshot.projects.some(project => project.projectId === primary && project.status === 'active')) {
      projectId = primary
      break
    }
    cursor = pages.find(page => page.id === cursor?.parentId && page.lifecycle === 'active')
  }
  return { spaceId: screen.spaceId, projectId, pageId: selected?.id ?? null }
}

/**
 * Queue location metadata for an ordinary local-owner Session; managed executions retain their own scope.
 * @param options - current authorized screen, target identity, and the authenticated location writer.
 * @returns whether an applicable location was acknowledged; failures reject before prompt admission.
 */
export async function selectSpaceConversationContext(options: {
  readonly screen: SpaceScreen
  readonly sessionId: string
  readonly subagent: boolean
  readonly surface: 'space' | 'teams'
  readonly unavailable: string
  readonly select: (request: ConversationContextLocation & { readonly sessionId: string }) =>
  Promise<RemoteResult<ConversationContextLocation>>
}): Promise<boolean> {
  const { screen, sessionId } = options
  if ((screen.actorId ?? 'owner') !== 'owner' || options.subagent || screen.managedSessionIds.includes(sessionId)) return false
  if (!screen.bindingsReady) throw new Error(screen.bindingsError ?? options.unavailable)
  const location = conversationContextLocation(screen, options.surface)
  if (location === null) throw new Error(options.unavailable)
  const result = await options.select({ sessionId, ...location })
  if (!result.ok) throw new Error(result.error.message)
  return true
}

/**
 * Select location ownership only for a visible product surface or its explicitly associated assistant.
 * @param panelId - current main panel, null for Work.
 * @param assistant - retained explicit assistant association.
 * @param screen - current space and person.
 * @param sessionId - conversation about to open or send.
 * @returns the owning surface, or null for unrelated Work conversations and stale associations.
 */
export function conversationContextSurface(panelId: string | null, assistant: TeamAssistantSelection | null,
  screen: Pick<SpaceScreen, 'spaceId' | 'actorId'>, sessionId: string): 'space' | 'teams' | null {
  if (panelId === 'spaces') return 'space'
  if (panelId === 'teams') return 'teams'
  return assistant?.sessionId === sessionId && assistant.spaceId === screen.spaceId
    && assistant.actorId === (screen.actorId ?? 'owner') ? assistant.surface : null
}
