/** Project authorized workspace locations into the sidebar's domain-independent grouping. */
import type { SessionHierarchyContribution, SessionHierarchyGroup } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

/**
 * Group each authorized topic at its recorded project and page context, followed by its agent.
 * @param screen - current person's authorized bindings and the complete set of managed IDs.
 * @param workspaces - registered directory titles for explicitly linked projects.
 * @param t - localized unavailable-ancestor and unnamed-project labels.
 * @returns visible paths plus managed IDs which cannot fall back into ordinary session groups.
 */
export function spaceSessionHierarchy(screen: Pick<SpaceScreen, 'bindings' | 'managedSessionIds' | 'executionSessionIds' | 'bindingsReady' | 'bindingsError' | 'error' | 'avatars'>,
  workspaces: readonly WorkspaceView[], t: SpaceTranslate): SessionHierarchyContribution {
  return {
    ready: screen.bindingsReady, error: screen.bindingsError ?? (!screen.bindingsReady ? screen.error : null),
    managedSessionIds: screen.managedSessionIds.map(id => id as SessionId),
    executionSessionIds: (screen.executionSessionIds ?? []).map(id => id as SessionId),
    entries: screen.bindings.map((binding) => {
      const location = binding.location
      const path: SessionHierarchyGroup[] = [{ id: binding.spaceId, label: location.spaceTitle, kind: 'workspace' }]
      if (location.project !== null) path.push({ id: `project:${location.project.id}`, kind: 'directory',
        label: location.project.title ?? workspaces.find(item => item.workspaceId === location.project?.directoryWorkspaceId)?.title
          ?? t('mounts.heading') })
      if (location.incomplete) path.push({ id: `unavailable:${binding.spaceId}`, kind: 'page', label: t('sidebar.inaccessiblePath') })
      for (const page of location.pages) path.push({ id: `page:${page.id}`, label: page.title, kind: 'page' })
      const image = binding.avatar.kind === 'image' ? screen.avatars[binding.avatar.blobId] : undefined
      path.push({ id: `agent:${binding.agentId}`, label: binding.name, kind: 'agent', purpose: binding.purpose,
        ...(binding.avatar.kind === 'emoji' && !binding.avatar.value.startsWith('icon:') ? { avatar: { kind: 'emoji', text: binding.avatar.value } as const }
          : image === undefined ? {} : { avatar: { kind: 'image', src: image } as const }) })
      return { sessionId: binding.sessionId as SessionId, path }
    }),
  }
}
