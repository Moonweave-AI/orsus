/** An agent's working surface exposes real conversations, assignments, and execution records. */
import { spaceFailureText } from './SpaceErrorBanner.tsx'
import { appLocale } from './format-locale.ts'
import { useEffect, useState } from 'react'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import { ErrorBar, EmptyState, SkeletonRows, Button, IconNewChatOutlineRegular, IconClockOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { AgentRecord, SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceBindingsValue } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { Avatar } from './SpaceConversationIdentity.tsx'
import css from './SpaceAgentWorkspace.module.css'
import { spacePagePath } from './page-location.ts'
import { spaceRunLabel } from './run-outcome.ts'

/**
 * Show the member's work and open its authorized session without editing its instructions.
 * @param props - member, visible assignments, and host-backed commands.
 * @returns the conversational entry or the actual execution history.
 */
export function SpaceAgentWorkspace({
  agent, snapshot, actions, t, activity, onOpenPage, onOpenSession, bindings = [], avatars = {}, renderSlot,
}: {
  readonly agent: AgentRecord & { id: string }
  readonly snapshot: SpaceSnapshot
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly bindings?: SpaceBindingsValue['bindings']
  readonly avatars?: Readonly<Record<string, string>>
  readonly activity: boolean
  readonly onOpenPage: (id: string) => void
  readonly onOpenSession: (id: string) => void
} & PropsRenderSlots<'space.agent.conversation'>) {
  const [opening, setOpening] = useState(false)
  const [expandedSessions, setExpandedSessions] = useState(false)
  const [expandedRuns, setExpandedRuns] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<Readonly<Record<string, number>>>({})
  const [loadedCatalog, setLoadedCatalog] = useState<string | null>(null)
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({})
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const sessionIds = JSON.stringify(bindings.map(binding => binding.sessionId))
  const catalogKey = `${agent.id}:${sessionIds}`
  // The host catalog supplies persisted topic titles; cancellation prevents an earlier agent's read from replacing this one.
  useEffect(() => {
    if (sessionIds === '[]' || activity) return
    let active = true
    setError(null)
    void actions.taskSessions(agent.id).then((sessions) => {
      if (active) {
        setTitles(Object.fromEntries(sessions.map(session => [session.sessionId, session.title])))
        setUpdatedAt(Object.fromEntries(sessions.map(session => [session.sessionId, session.updatedAt])))
        setLoadedCatalog(catalogKey)
      }
    }, (failure: unknown) => {
      if (active) setError(spaceFailureText(failure, t))
    })
    return () => { active = false }
  }, [agent.id, sessionIds, catalogKey, activity, actions.taskSessions, attempt])
  const tasks = snapshot.pages.filter(page => page.kind === 'task' && page.assigneeAgentId === agent.id && page.lifecycle === 'active')
  const runs = snapshot.runs.filter(run => run.ownerPrincipalId === agent.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  const orderedBindings = (loadedCatalog === catalogKey
    ? bindings.filter(binding => updatedAt[binding.sessionId] !== undefined) : [])
    .sort((a, b) => (updatedAt[b.sessionId] ?? 0) - (updatedAt[a.sessionId] ?? 0) || a.sessionId.localeCompare(b.sessionId))
  const conversationSessionId = bindings.find(binding => binding.sessionId === selectedSessionId)?.sessionId
    ?? orderedBindings[0]?.sessionId
  const openConversation = async (): Promise<void> => {
    if (opening) return
    setOpening(true)
    try {
      const sessionId = await actions.openAgentConversation(agent.id)
      if (sessionId !== null) setSelectedSessionId(sessionId)
    } finally { setOpening(false) }
  }
  if (activity) return <section className={css.activity} aria-label={t('agent.activity')}>
    {runs.length === 0 ? <EmptyState compact illustration="history" title={t('agent.workspace.noActivity')}
      body={t('agent.workspace.noActivityBody')} /> : (expandedRuns ? runs : runs.slice(0, 5)).map((run, index) => {
      const task = tasks.find(page => page.id === run.taskPageId)
      const previous = runs[index - 1]
      const day = new Date(run.startedAt).toLocaleDateString(appLocale())
      const outcome = spaceRunLabel(run, snapshot.acceptances, t)
      return <div key={run.id}>
        {previous !== undefined
          && new Date(previous.startedAt).toLocaleDateString(appLocale()) === day ? null : <h3 className={css.runDate}>
            {new Date(run.startedAt).toLocaleDateString(appLocale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</h3>}
        <article className={css.run}>
          <div className={css.runIdentity}><Avatar avatar={agent.avatar} name={agent.name}
            src={agent.avatar.kind === 'image' ? avatars[agent.avatar.blobId] : undefined} />
          <span aria-hidden="true"><IconClockOutlineRegular size={12} /></span></div>
          <div className={css.runContent}><div className={css.runHeader}><strong>{agent.name}</strong><span>{outcome}</span>
            <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })}</time></div>
          <div className={css.runBody}><button type="button" className={css.taskLink} onClick={() => { onOpenPage(run.taskPageId) }}>{task?.title ?? t('task.new')}</button>
            <p className={css.path}>{spacePagePath(snapshot.pages, run.taskPageId)}</p>
            {run.sessionId === null ? null : <Button size="sm" variant="ghost" onClick={() => {
              if (run.sessionId !== null) onOpenSession(run.sessionId)
            }}><IconNewChatOutlineRegular size={16} />{t('session.open')}</Button>}
          </div>
          </div>
        </article>
      </div>
    })}
    {runs.length <= 5 ? null : <Button size="sm" variant="ghost" onClick={() => { setExpandedRuns(value => !value) }}>
      {expandedRuns ? t('task.showLess') : t('task.showMore', { count: runs.length - 5 })}
    </Button>}
  </section>
  return <section className={css.workspace}>
    <p className={css.description}>{agent.duty || t('agent.workspace.noDuty')}</p>
    <div className={css.actions}>
      <Button variant="secondary" size="sm" disabled={opening || agent.status !== 'active'} onClick={() => { void openConversation() }}>
        <IconNewChatOutlineRegular size={16} />{opening ? t('agent.workspace.opening') : t('agent.workspace.conversation')}
      </Button>
      {conversationSessionId === undefined ? null : <Button size="sm" variant="ghost" onClick={() => { onOpenSession(conversationSessionId) }}>
        <IconNewChatOutlineRegular size={16} />{t('session.open')}
      </Button>}
    </div>
    {bindings.length === 0 || loadedCatalog === catalogKey || error !== null ? null
      : <SkeletonRows rows={2} label={t('execution.loadingSessions')} />}
    {orderedBindings.length === 0 ? null : <nav className={css.sessions} aria-label={t('agent.workspace.sessions')}>
      {(expandedSessions ? orderedBindings : orderedBindings.slice(0, 5)).map(binding => <button key={binding.sessionId} type="button" className={css.session}
        aria-pressed={binding.sessionId === conversationSessionId} onClick={() => { setSelectedSessionId(binding.sessionId) }}>
        <span>{titles[binding.sessionId] || t(`agent.workspace.source.${binding.purpose}`)}</span>
        {titles[binding.sessionId] ? <small>{t(`agent.workspace.source.${binding.purpose}`)}</small> : null}
        <small className={css.path}>{spacePagePath(snapshot.pages,
          runs.find(run => run.sessionId === binding.sessionId)?.taskPageId ?? agent.pageId)}</small>
      </button>)}
    </nav>}
    {orderedBindings.length <= 5 ? null : <Button size="sm" variant="ghost" onClick={() => { setExpandedSessions(value => !value) }}>
      {expandedSessions ? t('task.showLess') : t('task.showMore', { count: orderedBindings.length - 5 })}
    </Button>}
    {error === null ? null : <ErrorBar>{error}
      <Button size="sm" variant="ghost" onClick={() => { setAttempt(value => value + 1) }}>{t('editor.retry')}</Button>
    </ErrorBar>}
    <p className={css.access}>{t('agent.workspace.accessNote')}</p>
    {conversationSessionId === undefined ? null : renderSlot('space.agent.conversation', { sessionId: conversationSessionId })}
  </section>
}
