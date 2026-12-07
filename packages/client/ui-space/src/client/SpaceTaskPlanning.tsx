/** Task-local Agent kickoff and selection of an immutable draft's steps. */
import { useRef, useState } from 'react'
import { Button, IconSparkleRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import type { StructuredPlanState } from '@moonweaveai/cantilune-space/types'
import type { SpaceInjected } from './index.ts'
import css from './SpaceTaskPlanning.module.css'

type StartTaskPlanning = NonNullable<SpaceInjected['startTaskPlanning']>
type TaskPlanDraft = StructuredPlanState['versions'][number]

/**
 * Start the assigned Agent's task-specific native conversation.
 * @param props - task, displayed plan revision, and local product callbacks.
 * @returns kickoff status and the conversation link once admitted.
 */
export function SpaceTaskDraftKickoff({ taskId, plannerId, revision, canStart, start, openSession, t }: Pick<SpaceInjected, 'openSession' | 't'> & {
  taskId: string
  plannerId: string
  revision: number
  canStart: boolean
  start: StartTaskPlanning
}) {
  const request = useRef<{ revision: number; id: string } | null>(null)
  const [state, setState] = useState<{ kind: 'ready' | 'pending' | 'error' } | { kind: 'admitted'; sessionId: string }>({ kind: 'ready' })
  const draft = async (): Promise<void> => {
    if (state.kind === 'pending') return
    if (request.current?.revision !== revision) request.current = { revision, id: randomUUID() }
    setState({ kind: 'pending' })
    try {
      const result = await start({ taskId, plannerId, expectedRevision: revision, requestId: request.current.id })
      setState({ kind: 'admitted', sessionId: result.sessionId })
    } catch {
      setState({ kind: 'error' })
    }
  }
  if (!canStart && state.kind !== 'admitted' && state.kind !== 'pending') return null
  return <div className={css.kickoff}>
    {state.kind === 'admitted'
      ? <Button size="sm" variant="ghost" onClick={() => { openSession(state.sessionId) }}>{t('work.task.openDraftSession')}</Button>
      : <Button size="sm" variant="outline" disabled={state.kind === 'pending'} aria-busy={state.kind === 'pending'}
        onClick={() => { void draft() }}>
        <IconSparkleRegular size={14} />{t('work.task.draftWithAgent')}
      </Button>}
    {state.kind === 'error' ? <p className={css.error} role="alert">{t('work.task.requestDraftFailed')}</p> : null}
  </div>
}

/**
 * Review individual steps and commit the chosen set in one formal-plan update.
 * @param props - immutable current draft and a revision-checked human decision callback.
 * @returns proposed steps, review actions, and the current selection.
 */
export function SpaceTaskDraftReview({ draft, editable, t, commit }: Pick<SpaceInjected, 't'> & {
  draft: TaskPlanDraft
  editable: boolean
  commit: (phaseIds: readonly string[]) => Promise<boolean>
}) {
  const [decisions, setDecisions] = useState<ReadonlyMap<string, 'adopt' | 'drop'>>(new Map())
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const steps = draft.plan.phases
  const selected = steps.filter(step => decisions.get(step.id) === 'adopt').map(step => step.id)
  const decide = (stepId: string, decision: 'adopt' | 'drop'): void => {
    setDecisions(previous => new Map(previous).set(stepId, decision))
  }
  const submit = async (ids: readonly string[]): Promise<void> => {
    setPending(true)
    setFailed(false)
    try { if (!await commit(ids)) setFailed(true) } finally { setPending(false) }
  }
  return <div className={css.review}>
    <p>{draft.plan.goal}</p>
    <div className={css.heading}>
      <h3>{t('work.task.draftSteps')}</h3>
      {editable && steps.length > 1 ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => {
        setDecisions(new Map(steps.map(step => [step.id, 'adopt'] as const)))
      }}>{t('work.task.adoptAllSteps')}</Button> : null}
    </div>
    <ol className={css.steps}>{steps.map(step => <li key={step.id}>
      <div><span>{step.title}</span>{step.acceptance.length === 0 ? null : <p>{step.acceptance.join(' · ')}</p>}</div>
      {!editable ? null : <div className={css.actions} role="group" aria-label={t('work.task.setStepDecision', { title: step.title })}>
        <Button size="sm" variant={decisions.get(step.id) === 'adopt' ? 'outline' : 'ghost'} disabled={pending}
          aria-pressed={decisions.get(step.id) === 'adopt'} onClick={() => { decide(step.id, 'adopt') }}>{t('work.task.adoptStep')}</Button>
        <Button size="sm" variant={decisions.get(step.id) === 'drop' ? 'outline' : 'ghost'} disabled={pending}
          aria-pressed={decisions.get(step.id) === 'drop'} onClick={() => { decide(step.id, 'drop') }}>{t('work.task.dropStep')}</Button>
      </div>}
    </li>)}</ol>
    {editable ? <div className={css.footer}>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { void submit([]) }}>{t('work.task.discardDraft')}</Button>
      <Button size="sm" variant="primary" aria-busy={pending} disabled={pending || selected.length === 0 || decisions.size < steps.length}
        onClick={() => { void submit(selected) }}>{t('work.task.applySelectedSteps')}</Button>
    </div> : null}
    {failed ? <p className={css.error} role="alert">{t('teams.saveFailed')}</p> : null}
  </div>
}
