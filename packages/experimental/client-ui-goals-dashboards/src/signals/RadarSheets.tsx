/** Source management and story triage sheets. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Modal, Sheet, Switch, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { SignalsKey } from './locales.ts'
import { failureKey, formatTime, percent, severity, type SignalsTranslate } from './model.ts'
import type { SignalsPort } from './port.ts'
import type { SignalsInjected } from './Signals.tsx'
import type { SignalsDestination, SignalsDestinations, SignalsSourceView, SignalsStoryView, SignalsTaskReference, SignalsTriageRequest } from './types.ts'
import css from './Signals.module.css'

interface SheetAccess {
  readonly port: SignalsPort
  readonly t: SignalsTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly onClose: () => void
  readonly refresh: () => void
}

type SheetReader<T> = (port: SignalsPort, signal: AbortSignal) => Promise<RemoteResult<T>> | undefined

interface SheetMutation {
  readonly port: SignalsPort
  readonly accessSignal: AbortSignal | undefined
  readonly controller: AbortController
}

const readSources: SheetReader<readonly SignalsSourceView[]> = (port, signal) => port.listSources?.(signal)
const readDestinations: SheetReader<SignalsDestinations> = (port, signal) => port.destinations?.(signal)

function useSignalSheet<T>(port: SignalsPort, load: SheetReader<T>, accessSignal: AbortSignal | undefined) {
  const [current, setCurrent] = useState<T>()
  const [failure, setFailure] = useState<SignalsKey>()
  const [attempt, setAttempt] = useState(0)
  const mutation = useRef<SheetMutation>()
  const [writing, setWriting] = useState<SheetMutation>()
  const busy = writing?.port === port && writing.accessSignal === accessSignal && accessSignal?.aborted !== true
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    void load(port, signal)?.then((result) => {
      if (signal.aborted) return
      if (result.ok) setCurrent(result.value)
      else setFailure(failureKey(result.error))
    }, () => { if (!signal.aborted) setFailure('error.generic') })
    return () => { controller.abort() }
  }, [port, load, accessSignal, attempt])
  useEffect(() => () => {
    mutation.current?.controller.abort()
    mutation.current = undefined
  }, [port, accessSignal])

  const retry = (): void => { setFailure(undefined); setAttempt(count => count + 1) }
  const run = async <R,>(action: (signal: AbortSignal) => Promise<RemoteResult<R>>, done: (value: R) => void): Promise<void> => {
    if (mutation.current !== undefined || accessSignal?.aborted === true) return
    const controller = new AbortController()
    const entry = { port, accessSignal, controller }
    mutation.current = entry
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setWriting(entry)
    setFailure(undefined)
    try {
      const result = await action(signal)
      if (signal.aborted) return
      if (result.ok) done(result.value)
      else setFailure(failureKey(result.error))
    } catch {
      if (!signal.aborted) setFailure('error.generic')
    } finally {
      if (mutation.current === entry) {
        mutation.current = undefined
        setWriting(undefined)
      }
    }
  }
  return { current, failure, busy, retry, run }
}

/**
 * Manage durable, shared source registration and mute policy.
 * @param props - source port and sheet actions.
 * @returns source list with an add form.
 */
export function SourcesSheet({
  port, t, accessSignal, onClose, refresh, canManage,
}: SheetAccess & { readonly canManage: boolean }): ReactNode {
  const { current, failure, busy, retry, run } = useSignalSheet(port, readSources, accessSignal)
  const { setSourceMuted, removeSource, addSource } = port
  const [id, setId] = useState('')
  const changed = (): void => { refresh(); retry() }
  const toggle = (row: SignalsSourceView): void => {
    if (setSourceMuted !== undefined) void run(signal => setSourceMuted({ sourceId: row.id, muted: !row.muted }, signal), changed)
  }
  const remove = (row: SignalsSourceView): void => {
    if (removeSource !== undefined) void run(signal => removeSource({ sourceId: row.id }, signal), changed)
  }
  return <Modal open className={css.sourceDialog ?? ''} title={t('source.manage')} closeLabel={t('cancel')} onClose={onClose}
    description={t('source.description')}
    footer={<Button variant="primary" onClick={onClose}>{t('source.done')}</Button>}>
    <div className={css.sheetStack}>
      <p className={css.sourceHint}>{t('source.hint')}</p>
      {failure === undefined ? null : <div role="alert"><p>{t(failure)}</p><Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>}
      {current === undefined ? failure === undefined ? <p role="status">{t('loading')}</p> : null
        : current.length === 0 ? <p>{t('source.empty')}</p> : <ul className={css.sourceRows}>
          {current.map(row => <li key={row.id}><span>{row.id}</span><div className={css.sheetActions}>
            {!canManage || setSourceMuted === undefined ? null : <Switch label={t(row.muted ? 'source.unmute' : 'source.mute')} checked={!row.muted} disabled={busy}
              onChange={() => { toggle(row) }} />}
            {!canManage || !row.custom || removeSource === undefined ? null : <Button variant="ghost" size="sm" disabled={busy}
              onClick={() => { remove(row) }}>{t('source.remove')}</Button>}
          </div></li>)}
        </ul>}
      {!canManage || addSource === undefined ? null : <form className={css.addSource} onSubmit={(event) => {
        event.preventDefault()
        void run(signal => addSource({ sourceId: id.trim() }, signal), () => { setId(''); changed() })
      }}>
        <label>{t('source.id')}<Input value={id} maxLength={200} required onChange={(event) => { setId(event.target.value) }} /></label>
        <div><Button disabled={busy || id.trim() === ''} variant="primary" type="submit">{t('source.add')}</Button></div>
      </form>}
    </div>
  </Modal>
}

type Action = Exclude<SignalsTriageRequest['kind'], 'save'>

function DestinationSelect({ label, placeholder, rows, value, setValue, disabled }: {
  readonly label: string
  readonly placeholder: string
  readonly rows: readonly SignalsDestination[]
  readonly value: string
  readonly setValue: (value: string) => void
  readonly disabled: boolean
}): ReactNode {
  return <label>{label}
    <select value={value} required disabled={disabled} onChange={(event) => { setValue(event.target.value) }}>
      <option value="">{placeholder}</option>
      {rows.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
    </select>
  </label>
}

function hasDestination(rows: readonly SignalsDestination[], id: string): boolean {
  return rows.some(row => row.id === id)
}

/**
 * View a story and apply the selected disposition.
 * @param props - visible story and authenticated mutation port.
 * @returns the focused story sheet.
 */
export function StorySheet({ story, port, t, accessSignal, onClose, refresh, onDone, openTask }: SheetAccess & {
  readonly story: SignalsStoryView
  readonly onDone: (kind: Action) => void
  readonly openTask: SignalsInjected['openTask']
}): ReactNode {
  const { current, failure, busy, retry, run } = useSignalSheet(port, readDestinations, accessSignal)
  const formId = useId()
  const [confirmingIgnore, setConfirmingIgnore] = useState(false)
  const [taskUnavailable, setTaskUnavailable] = useState(false)
  const [openingTask, setOpeningTask] = useState(false)
  const taskNavigation = useRef<AbortController>()
  useEffect(() => () => { taskNavigation.current?.abort() }, [])
  const [project, setProject] = useState('')
  const [owner, setOwner] = useState('')
  const [agent, setAgent] = useState('')
  const [goal, setGoal] = useState('')
  const triage = port.triage
  const storyId = story.id
  const agents = current?.agents.filter(candidate => !story.dispatches?.some(dispatch => dispatch.agentId === candidate.id
    && dispatch.state !== 'pending' && dispatch.state !== 'starting')) ?? []
  const canConvert = current !== undefined && story.task === undefined
    && hasDestination(current.projects, project) && hasDestination(current.owners, owner)
  const canDispatch = hasDestination(agents, agent)
  const canReport = current !== undefined && hasDestination(current.goals, goal)
  const submit = (request: Exclude<SignalsTriageRequest, { readonly kind: 'save' }>): void => {
    if (triage === undefined) return
    void run(signal => triage(request, signal), () => { refresh(); onDone(request.kind); onClose() })
  }
  const level = severity(story.score.relevance)
  const openLinkedTask = async (task: SignalsTaskReference): Promise<void> => {
    if (openTask === undefined || taskNavigation.current !== undefined) return
    const controller = new AbortController()
    taskNavigation.current = controller
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setOpeningTask(true)
    setTaskUnavailable(false)
    try {
      const opened = await openTask(task, story.title, signal)
      if (signal.aborted) return
      if (opened) onClose()
      else setTaskUnavailable(true)
    } catch {
      if (!signal.aborted) setTaskUnavailable(true)
    } finally {
      taskNavigation.current = undefined
      if (!signal.aborted) setOpeningTask(false)
    }
  }
  const task = story.task
  const footer = triage === undefined && (task === undefined || openTask === undefined) ? null : <div className={css.storyFooter}>
    {triage === undefined ? null : <>
      {confirmingIgnore ? <>
        <Button size="sm" disabled={busy} onClick={() => { setConfirmingIgnore(false) }}>{t('triage.cancelIgnore')}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { submit({ kind: 'ignore', storyId }) }}>
          {t('triage.confirmIgnore')}
        </Button>
      </> : <Button size="sm" disabled={busy} onClick={() => { setConfirmingIgnore(true) }}>{t('triage.ignore')}</Button>}
      <Button size="sm" disabled={busy} aria-pressed={story.saved === true}
        onClick={() => { void run(signal => triage({ kind: 'save', storyId, saved: story.saved !== true }, signal), refresh) }}>
        {t(story.saved === true ? 'triage.unsave' : 'triage.save')}
      </Button>
    </>}
    {task !== undefined ? openTask === undefined ? null : (
      <Button variant="accent" size="sm" disabled={openingTask} onClick={() => { void openLinkedTask(task) }}>{t('task.open')}</Button>
    ) : triage === undefined ? null : (
      <Button type="submit" form={formId} variant="accent" size="sm" disabled={busy || !canConvert}>
        {t('task.create')}
      </Button>
    )}
  </div>
  return <Sheet open className={css.storySheet ?? ''} title={story.title} closeLabel={t('cancel')} onClose={onClose} footer={footer}>
    <div className={css.sheetStack}>
      <div className={css.storyMeta}>
        <Tag tone={level.tone}>{t(level.key)}</Tag>
        <span>{t('sources', { sources: story.sources.join(', ') })}</span>
        <span>{t('relevance', { percent: percent(story.score.relevance) })}</span>
        <span>{formatTime(story.lastSeen)}</span>
      </div>
      {task === undefined ? null : <p>{t('task.linked')}</p>}
      {taskUnavailable ? <p role="alert">{t('task.unavailable')}</p> : null}
      {failure === undefined ? null : <div role="alert"><p>{t(failure)}</p><Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>}
      {confirmingIgnore ? <p className={css.ignoreHint} role="status">{t('triage.ignoreHint')}</p> : null}
      {triage === undefined ? null : current === undefined ? failure === undefined ? <p role="status">{t('loading')}</p> : null : (
        <section className={css.storyActions} aria-label={t('triage.heading')}>
          <h2>{t('triage.heading')}</h2>
          {task !== undefined ? null : current.projects.length === 0 || current.owners.length === 0 ? <p>{t('triage.noTaskDestinations')}</p> : (
            <form id={formId} className={css.taskFields} onSubmit={(event) => {
              event.preventDefault()
              if (canConvert) submit({ kind: 'task', storyId, projectId: project, ownerId: owner })
            }}>
              <DestinationSelect label={t('triage.project')} placeholder={t('triage.choose')} rows={current.projects}
                value={project} setValue={setProject} disabled={busy} />
              <DestinationSelect label={t('triage.owner')} placeholder={t('triage.choose')} rows={current.owners}
                value={owner} setValue={setOwner} disabled={busy} />
            </form>
          )}
          {agents.length === 0 && current.goals.length === 0 ? null : <div className={css.storyRoutes}>
            {agents.length === 0 ? null : <form onSubmit={(event) => {
              event.preventDefault()
              if (canDispatch) submit({ kind: 'agent', storyId, agentId: agent })
            }}>
              <DestinationSelect label={t('triage.agentLabel')} placeholder={t('triage.choose')} rows={agents}
                value={agent} setValue={setAgent} disabled={busy} />
              <Button type="submit" size="sm" variant="outline" disabled={busy || !canDispatch}>{t('triage.agent')}</Button>
            </form>}
            {current.goals.length === 0 ? null : <form onSubmit={(event) => {
              event.preventDefault()
              if (canReport) submit({ kind: 'risk', storyId, goalId: goal })
            }}>
              <DestinationSelect label={t('triage.goal')} placeholder={t('triage.choose')} rows={current.goals}
                value={goal} setValue={setGoal} disabled={busy} />
              <Button type="submit" size="sm" variant="outline" disabled={busy || !canReport}>{t('triage.risk')}</Button>
            </form>}
          </div>}
        </section>
      )}
      {story.dispatches === undefined ? null : <section className={css.storyActions} aria-label={t('dispatch.heading')}>
        <h2>{t('dispatch.heading')}</h2>
        <ul className={css.sourceRows}>{story.dispatches.map(({ id, agentLabel, state, task, execution }) => <li key={id}>
          <div><strong>{agentLabel ?? t('dispatch.agent')}</strong>
            <p>{t(`dispatch.state.${state}`)}</p>
            {execution === undefined ? null : <p>{t(`dispatch.run.${execution.phase}`)}
              {execution.failureCode === undefined ? null : <> · {execution.failureCode}</>}</p>}
          </div>
          {openTask === undefined || task === undefined ? null : <Button variant="ghost" size="sm" disabled={openingTask}
            onClick={() => { void openLinkedTask(task) }}>{t('task.open')}</Button>}
        </li>)}</ul>
      </section>}
      {story.signals.length === 0 ? null : <ul className={css.sourceRows}>
        {story.signals.map((signal, index) => <li key={index}>{signal.title} · {signal.source}</li>)}
      </ul>}
    </div>
  </Sheet>
}
