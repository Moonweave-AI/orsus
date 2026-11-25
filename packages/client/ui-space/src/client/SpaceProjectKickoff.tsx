/** Review and adopt a draft produced in the project's native planning Session. */
import { useId, useRef, useState } from 'react'
import { Button, ConflictNotice, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { StructuredPlanState } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import css from './SpaceTeamWorkbench.module.css'

type Draft = StructuredPlanState['versions'][number]

/** Latest kickoff attempt displayed alongside the server-retained draft. */
export type ProjectKickoffState =
  | { readonly status: 'starting'; readonly agentId: string; readonly requestId: string }
  | { readonly status: 'started'; readonly sessionId: string }
  | { readonly status: 'adopted'; readonly sessionId?: string }
  | { readonly status: 'failed'; readonly agentId: string; readonly requestId: string; readonly error: string }

/**
 * Show a native planning attempt and an immutable, selectable milestone and task draft.
 * @param props - current server plan, attempt state and authorized native actions.
 * @returns the kickoff review section.
 */
export function SpaceProjectKickoff({
  projectId, attempt, plan, t, adopt, onRetry, onReload, onClose, onApplied, openSession, getPlanningSession,
}: {
  projectId: string
  attempt: ProjectKickoffState | undefined
  plan: StructuredPlanState | undefined
  t: SpaceInjected['t']
  adopt: NonNullable<SpaceInjected['adoptProjectPlan']>
  onRetry: (agentId: string, requestId: string) => void
  onReload: () => Promise<void>
  onClose: () => void
  onApplied: () => void
  openSession: SpaceInjected['openSession']
  getPlanningSession?: (id: string) => Promise<string | null>
}) {
  const heading = useId()
  const [adopting, setAdopting] = useState(false)
  const [openingSession, setOpeningSession] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const retainedSessionId = attempt?.status === 'started' || attempt?.status === 'adopted' ? attempt.sessionId : undefined
  const draft = plan?.versions.find(version => version.version === plan.draftVersion)
  const adopted = attempt?.status === 'adopted' || (attempt === undefined && plan?.activeVersion != null && draft === undefined)
  const canOpenSession = retainedSessionId !== undefined
    || getPlanningSession !== undefined && (draft !== undefined || adopted) && attempt?.status !== 'starting'
  const loadSession = async (): Promise<void> => {
    if (openingSession) return
    setOpeningSession(true)
    setSessionError(null)
    try {
      const sessionId = retainedSessionId ?? await getPlanningSession?.(projectId)
      if (sessionId == null) setSessionError(t('work.project.noPlanningSession'))
      else openSession(sessionId)
    } catch (cause) {
      setSessionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOpeningSession(false)
    }
  }
  return <section className={css.kickoff} aria-labelledby={heading}>
    <header className={css.sectionHeading}>
      <h2 id={heading}>{t('work.project.planTitle')}</h2>
      <Button size="sm" variant="ghost" disabled={adopting} onClick={onClose}>{t('reference.close')}</Button>
    </header>
    {attempt?.status === 'starting' ? <p role="status"><StateDot state="ongoing" /> {t('work.project.planning')}</p> : null}
    {attempt?.status === 'failed' ? <p role="alert">{attempt.error} <Button size="sm" variant="ghost"
      onClick={() => { onRetry(attempt.agentId, attempt.requestId) }}>{t('editor.retry')}</Button></p> : null}
    {!canOpenSession ? null : <Button size="sm" variant="ghost" disabled={openingSession}
      onClick={() => { void loadSession() }}>{t('work.project.openPlanningSession')}</Button>}
    {sessionError === null ? null : <p role="alert">{sessionError}</p>}
    {plan !== undefined && draft !== undefined && attempt?.status !== 'starting'
      ? <DraftReview projectId={projectId} draft={draft} revision={plan.revision} t={t} adopt={adopt}
        onReload={onReload} onApplied={onApplied} onBusy={setAdopting} />
      : adopted ? <p role="status">{t('work.project.applied')}</p>
        : attempt?.status !== 'started' ? null : <p role="status">{t('work.project.noDraft')}
          <Button size="sm" variant="ghost" onClick={() => { void onReload() }}>{t('reference.retry')}</Button></p>}
  </section>
}

function DraftReview({ projectId, draft, revision, t, adopt, onReload, onApplied, onBusy }: {
  projectId: string
  draft: Draft
  revision: number
  t: SpaceInjected['t']
  adopt: NonNullable<SpaceInjected['adoptProjectPlan']>
  onReload: () => Promise<void>
  onApplied: () => void
  onBusy: (pending: boolean) => void
}) {
  const latest = useRef({ revision, draft })
  latest.current = { revision, draft }
  const [base, setBase] = useState(latest.current)
  const [excluded, setExcluded] = useState({ milestones: [] as string[], tasks: [] as string[] })
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(randomUUID())
  const inFlight = useRef(false)
  const milestoneIds = base.draft.plan.milestones.filter(item => !excluded.milestones.includes(item.id)).map(item => item.id)
  const requestedTasks = base.draft.plan.taskBlueprints.filter(item => !excluded.tasks.includes(item.id))
  const taskBlueprintIds = requestedTasks
    .filter(item => item.milestoneId === undefined || milestoneIds.includes(item.milestoneId))
    .map(item => item.id)
  const conflict = base.revision !== revision
  const reload = async (keep: boolean): Promise<void> => {
    try {
      await onReload()
      const next = latest.current
      setBase(next)
      setExcluded(keep ? {
        milestones: next.draft.plan.milestones.filter(item => !milestoneIds.includes(item.id)).map(item => item.id),
        tasks: next.draft.plan.taskBlueprints.filter(item => !requestedTasks.some(task => task.id === item.id)).map(item => item.id),
      } : { milestones: [], tasks: [] })
      request.current = randomUUID()
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  const toggle = (group: keyof typeof excluded, id: string, checked: boolean): void => {
    setExcluded(current => ({ ...current, [group]: checked ? current[group].filter(item => item !== id) : [...current[group], id] }))
    request.current = randomUUID()
    setError(null)
  }
  const apply = async (): Promise<void> => {
    if (inFlight.current || conflict || milestoneIds.length + taskBlueprintIds.length === 0) return
    inFlight.current = true
    setPending(true)
    onBusy(true)
    setError(null)
    try {
      await adopt({
        projectId, expectedRevision: base.revision, draftVersion: base.draft.version,
        milestoneIds, taskBlueprintIds, requestId: request.current,
      })
      onApplied()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      inFlight.current = false
      setPending(false)
      onBusy(false)
    }
  }
  return <>
    <p>{t('work.project.planReview')}</p>
    {conflict ? <ConflictNotice title={t('work.project.planConflict')} body={t('work.project.planConflictBody')}
      reloadLabel={t('reference.retry')} keepLabel={t('work.project.keepSelections')}
      onReload={() => { void reload(false) }} onKeepMine={() => { void reload(true) }} /> : null}
    <div className={css.kickoffGrid}>
      <fieldset disabled={pending || conflict}>
        <legend>{t('work.project.milestones', { picked: milestoneIds.length, total: base.draft.plan.milestones.length })}</legend>
        {base.draft.plan.milestones.map(item => <label key={item.id} className={css.checkbox}>
          <input type="checkbox" checked={milestoneIds.includes(item.id)}
            onChange={(event) => { toggle('milestones', item.id, event.target.checked) }} />
          <span>{item.title}{item.acceptance.length === 0 ? null : <small>{item.acceptance.join(' · ')}</small>}</span>
        </label>)}
      </fieldset>
      <fieldset disabled={pending || conflict}>
        <legend>{t('work.project.tasks', { picked: taskBlueprintIds.length, total: base.draft.plan.taskBlueprints.length })}</legend>
        {base.draft.plan.taskBlueprints.map((item) => {
          const milestone = base.draft.plan.milestones.find(candidate => candidate.id === item.milestoneId)
          return <label key={item.id} className={css.checkbox}>
            <input type="checkbox" checked={taskBlueprintIds.includes(item.id)}
              disabled={item.milestoneId !== undefined && !milestoneIds.includes(item.milestoneId)}
              onChange={(event) => { toggle('tasks', item.id, event.target.checked) }} />
            <span>{item.title}{milestone === undefined ? null : <small>{milestone.title}</small>}
              {item.objective === '' ? null : <small>{item.objective}</small>}
              {item.acceptance.length === 0 ? null : <small>{item.acceptance.join(' · ')}</small>}</span>
          </label>
        })}
      </fieldset>
    </div>
    {error === null ? null : <p role="alert">{error}
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { void reload(true) }}>{t('work.project.keepSelections')}</Button>
    </p>}
    <Button variant="primary" disabled={pending || conflict || milestoneIds.length + taskBlueprintIds.length === 0}
      onClick={() => { void apply() }}>{t('work.project.applyPlan')}</Button>
  </>
}
