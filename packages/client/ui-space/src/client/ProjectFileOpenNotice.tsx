/** File-opening feedback lives outside the project pane that initiated the gesture. */
import { Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceInjected } from './index.ts'

/**
 * Announce the native adapter's result for the current person without replacing the file content.
 * @param props - shared workspace observation, actions and localized copy.
 * @returns the existing Toast primitive, or no stale/foreign-person notice.
 */
export function ProjectFileOpenNotice({ useSpace, actions, t }:
Pick<SpaceInjected, 'useSpace' | 'actions' | 't'>) {
  const notice = useSpace(state => state.projectFileNotice)
  const spaceId = useSpace(state => state.spaceId)
  const actorId = useSpace(state => state.actorId ?? 'owner')
  if (notice == null || notice.spaceId !== spaceId || notice.actorId !== actorId) return null
  return <Toast key={notice.seq} text={t(`project.fileNative.${notice.kind}`, { name: notice.name })}
    {...notice.kind === 'opened' || notice.kind === 'revealed' ? { tone: 'success' as const } : {}}
    onDone={() => { actions.dismissProjectFileNotice(notice.seq) }} />
}
