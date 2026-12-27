/** Teams scope stays visible beside the normal assistant composer until explicitly added to its draft. */
import { useState } from 'react'
import { ErrorBar, Button, ReferenceChip, Tooltip, IconCloseOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceScreen } from './store.ts'
import { conversationContextLocation, teamCollaborationContext, type TeamCollaborationContext } from './team-collaboration.ts'
import css from './SpaceTeamContext.module.css'

/** Session selected by the existing assistant owner, scoped to the person who opened it. */
export interface TeamAssistantSelection {
  readonly sessionId: string
  readonly spaceId: string
  readonly actorId: string
  readonly surface: 'space' | 'teams'
}

/** Current workspace state and explicit draft insertion supplied by the root plugin. */
export interface SpaceTeamContextInjected {
  readonly hooks: {
    readonly space: ObservableSnapshot<SpaceScreen>
    readonly teamAssistant: ObservableSnapshot<TeamAssistantSelection | null>
  }
  readonly addContext: (context: TeamCollaborationContext) => boolean
  readonly dismiss: () => void
}

/**
 * Offer the following or pinned object without changing existing messages or execution inputs.
 * @param props - retained Session identity, current authorized selection, and draft-only actions.
 * @returns a removable discussion chip and an explicit Add to message action for this assistant.
 */
export function SpaceTeamContext({ sessionId, useSpace, useTeamAssistant, addContext, dismiss, t }:
PropsRuntime<'conversation.input.dock'> & PropsLocale<'space'> & InjectFace<SpaceTeamContextInjected>) {
  const screen = useSpace(value => value)
  const selected = useTeamAssistant(value => value)
  const [error, setError] = useState(false)
  if (selected?.sessionId !== sessionId || selected.spaceId !== screen.spaceId
    || selected.actorId !== (screen.actorId ?? 'owner')) return null
  const location = selected.surface === 'space' ? conversationContextLocation(screen, 'space') : null
  const page = screen.snapshot?.pages.find(item => item.id === location?.pageId)
  const context = selected.surface === 'space' ? page === undefined ? null
    : { spaceId: screen.spaceId, actorId: screen.actorId ?? 'owner', pageId: page.id, title: page.title,
      type: page.kind === 'task' ? 'task' as const : page.organizationRole === 'project' ? 'project' as const : 'page' as const,
      mode: 'follow' as const } : teamCollaborationContext(screen)
  if (context === null) return null
  return <div className={css.dock} aria-label={t('workbench.scope')}>
    <div className={css.row}><span className={css.label}>{t(context.mode === 'pinned' ? 'workbench.pinned' : 'workbench.follow')}</span>
      <div className={css.reference}><ReferenceChip label={context.title} title={context.title} appearance="file" /></div>
      <Button size="sm" variant="ghost" onClick={() => { setError(!addContext(context)) }}>{t('workbench.addContext')}</Button>
      <Tooltip label={t('reference.close')}><Button size="sm" variant="ghost" aria-label={t('reference.close')} onClick={dismiss}>
        <IconCloseOutlineRegular size={14} /></Button></Tooltip>
    </div>
    {error ? <ErrorBar onDismiss={() => { setError(false) }}>{t('workbench.contextBusy')}</ErrorBar> : null}
  </div>
}
