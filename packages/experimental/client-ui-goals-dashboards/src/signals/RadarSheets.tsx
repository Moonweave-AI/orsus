/** Source management and story triage sheets. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Modal, Sheet, Switch, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { SignalsKey } from './locales.ts'
import { failureKey, severity, type SignalsTranslate } from './model.ts'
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
    footer={<Button variant="primary" onClick={onClose}>{t('source.done')}</Button>}>
    <div className={css.sheetStack}>
      <p className={css.muted}>{t('source.hint')}</p>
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
      {!canManage || addSource === undefined ? null : <form className={css.sheetStack} onSubmit={(event) => {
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

function options(view: SignalsDestinations, kind: Action, story: SignalsStoryView): readonly SignalsDestination[] {
  switch (kind) {
    case 'task': return view.projects
    case 'agent': return view.agents.filter(agent => !story.dispatches?.some(dispatch => dispatch.agentId === agent.id
      && dispatch.state !== 'pending' && dispatch.state !== 'starting'))
    case 'risk': return view.goals
    case 'ignore': return []
  }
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
  const [kind, setKind] = useState<Action>()
  const [taskUnavailable, setTaskUnavailable] = useState(false)
  const [openingTask, setOpeningTask] = useState(false)
  const taskNavigation = useRef<AbortController>()
  useEffect(() => () => { taskNavigation.current?.abort() }, [])
  const [destination, setDestination] = useState('')
  const [owner, setOwner] = useState('')
  const triage = port.triage
  const choose = (next: Action): void => {
    setKind(next)
    setDestination('')
    setOwner('')
  }
  const submit = (kind: Action): void => {
    if (triage === undefined) return
    const base = { storyId: story.id }
    const request: SignalsTriageRequest = kind === 'ignore' ? { ...base, kind }
      : kind === 'agent' ? { ...base, kind, agentId: destination }
        : kind === 'risk' ? { ...base, kind, goalId: destination }
          : { ...base, kind, projectId: destination, ownerId: owner }
    void run(signal => triage(request, signal), () => { refresh(); onDone(kind); onClose() })
  }
  const level = severity(story.score.relevance)
  const destinations = current === undefined || kind === undefined ? [] : options(current, kind, story)
  const validDestination = destinations.some(row => row.id === destination)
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
  return <Sheet open className={css.storySheet ?? ''} title={story.title} closeLabel={t('cancel')} onClose={onClose}>
    <div className={css.sheetStack}>
      <p><Tag tone={level.tone}>{t(level.key)}</Tag></p>
      <p className={css.muted}>{t('sources', { sources: story.sources.join(', ') })}</p>
      {story.signals.length === 0 ? null : <ul className={css.sourceRows}>
        {story.signals.map((signal, index) => <li key={index}>{signal.title} · {signal.source}</li>)}
      </ul>}
      {story.task === undefined ? null : <div className={css.sheetActions}>
        <p>{t('task.linked')}</p>
        {openTask === undefined ? null : <Button variant="ghost" size="sm" disabled={openingTask}
          onClick={() => { if (story.task !== undefined) void openLinkedTask(story.task) }}>{t('task.open')}</Button>}
      </div>}
      {story.dispatches === undefined ? null : <section aria-label={t('dispatch.heading')}>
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
      {taskUnavailable ? <p role="alert">{t('task.unavailable')}</p> : null}
      {failure === undefined ? null : <div role="alert"><p>{t(failure)}</p><Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>}
      {triage === undefined ? null : <div className={css.sheetActions}>
        <Button variant="outline" size="sm" disabled={busy} aria-pressed={story.saved === true}
          onClick={() => { void run(signal => triage({ kind: 'save', storyId: story.id, saved: story.saved !== true }, signal), refresh) }}>
          {t(story.saved === true ? 'triage.unsave' : 'triage.save')}
        </Button>
        {story.task !== undefined ? null : <Button variant="outline" size="sm" disabled={busy} onClick={() => { choose('task') }}>{t('task.create')}</Button>}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { choose('agent') }}>{t('triage.agent')}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { choose('risk') }}>{t('triage.risk')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { choose('ignore') }}>{t('triage.ignore')}</Button>
      </div>}
      {kind === 'ignore' ? <div className={css.sheetActions}>
        <p>{t('triage.ignoreHint')}</p><Button variant="primary" disabled={busy} onClick={() => { submit(kind) }}>{t('triage.ignore')}</Button>
      </div> : kind === undefined ? null : current === undefined ? failure === undefined ? <p role="status">{t('loading')}</p> : null
        : destinations.length === 0 || kind === 'task' && current.owners.length === 0 ? <p>{t('triage.noDestinations')}</p>
          : <form className={css.sheetStack} onSubmit={(event) => { event.preventDefault(); if (validDestination) submit(kind) }}>
            <label>{t(kind === 'task' ? 'triage.project' : kind === 'agent' ? 'triage.agentLabel' : 'triage.goal')}
              <select value={destination} required onChange={(event) => { setDestination(event.target.value) }}>
                <option value="">{t('triage.choose')}</option>
                {destinations.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
              </select>
            </label>
            {kind !== 'task' ? null : <label>{t('triage.owner')}
              <select value={owner} required onChange={(event) => { setOwner(event.target.value) }}>
                <option value="">{t('triage.choose')}</option>
                {current.owners.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
              </select>
            </label>}
            <div><Button type="submit" variant="primary" disabled={busy || !validDestination || kind === 'task' && owner === ''}>{t('triage.apply')}</Button></div>
          </form>}
    </div>
  </Sheet>
}
