/** Manual reminder creation in the Automation catalog sheet. */
import { useId, useRef, useState, type ReactNode } from 'react'
import { ErrorBar, Button, Input, Sheet, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { ScheduleFormCreateRequest, ScheduleRecord } from '@moonweaveai/orsus-schedule/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import css from './ScheduleEditor.module.css'
import type { TaskManagerKey } from './task-manager-locales.ts'
import { composeScheduleInstruction } from './schedule-instruction.ts'

type Translator = PropsLocale<'schedule.manager'>['t']
type ScheduleInput = ScheduleFormCreateRequest['schedule']
type Frequency = 'weekdays' | 'daily' | 'weekly' | 'once' | 'interval' | 'cron'

const frequencies = {
  weekdays: 'rule.weekdays', daily: 'rule.daily', weekly: 'rule.weekly',
  once: 'rule.once', interval: 'rule.everyMinutes', cron: 'rule.cron',
} as const satisfies Record<Frequency, TaskManagerKey>
const weekdays = [1, 2, 3, 4, 5, 6, 7] as const

/** Outcome of a confirmed form save, an input refusal, or a transport failure. */
export type ScheduleEditorResult =
  | { readonly record: ScheduleRecord }
  | { readonly code: 'unavailable' | 'invalid' | 'unconfirmed'; readonly sessionId?: SessionId }

/** Write a manual schedule using an existing or newly created original Session. */
export type CreateScheduleFromEditor = (
  schedule: ScheduleInput, sessionId?: SessionId,
) => Promise<ScheduleEditorResult>

/**
 * Render an editor section with a localized heading and its fields.
 * @param props - position, section heading and controls.
 * @returns the labelled field group.
 */
export function ScheduleEditorSection({ number, title, children }: {
  number: number
  title: string
  children: ReactNode
}) {
  const id = useId()
  return <section className={css.step} aria-labelledby={id}>
    <span className={css.stepNumber} aria-hidden="true">{number}</span>
    <div className={css.stepBody}>
      <h3 id={id}>{title}</h3>
      {children}
    </div>
  </section>
}

/**
 * Summarize the displayed timing, linked assistant, and instruction.
 * @param props - recurrence label, current instructions, and localized copy.
 * @returns the form preview.
 */
export function ScheduleEditorPreview({ when, instruction, t }: {
  when: string
  instruction: string
  t: Translator
}) {
  return <div className={css.preview}>
    <p>{t('editor.preview')}</p>
    <div className={css.tags}>
      <Tag tone="warning">{when}</Tag>
      <span aria-hidden="true">→</span>
      <Tag tone="info">{t('editor.assistant')}</Tag>
      <Tag tone="neutral" className={css.previewText}>{instruction || t('editor.instructionPlaceholder')}</Tag>
      <Tag tone="success">{t('editor.sendToSession')}</Tag>
    </div>
  </div>
}

interface Timing {
  readonly frequency: Frequency
  readonly time: string
  readonly timeZone: string
  readonly date: string
  readonly selectedDays: readonly number[]
  readonly interval: string
  readonly expression: string
}

function scheduleInput(title: string, prompt: string, timing: Timing): ScheduleInput {
  const time = timing.time.length === 5 ? `${timing.time}:00` : timing.time
  const local = { time, time_zone: timing.timeZone.trim() }
  const content = { title: title.trim(), prompt: prompt.trim() }
  switch (timing.frequency) {
    case 'daily': return { ...content, daily: local }
    case 'weekdays': return { ...content, weekly: { ...local, weekdays: [...weekdays.slice(0, 5)] } }
    case 'weekly': return { ...content, weekly: { ...local, weekdays: [...timing.selectedDays] } }
    case 'once': return { ...content, at: { ...local, date: timing.date } }
    case 'interval': return { ...content, every_seconds: Number(timing.interval) * 60 }
    case 'cron': return { ...content, cron: { expression: timing.expression.trim(), time_zone: local.time_zone } }
  }
  return assertNever(timing.frequency)
}

const creationFailure = {
  invalid: 'editor.invalid',
  unavailable: 'editor.unavailable',
  unconfirmed: 'editor.unconfirmed',
} as const satisfies Record<Extract<ScheduleEditorResult, { code: string }>['code'], TaskManagerKey>

/**
 * Render a standalone reminder form whose save arms the validated schedule.
 * @param props - catalog Session choices, localized copy, write callback, and navigation actions.
 * @returns the open create sheet.
 */
export function ScheduleEditor({ sessions, onCreate, onCreated, onClose, onRule, t }: {
  sessions: readonly { readonly id: SessionId; readonly title: string }[]
  onCreate: CreateScheduleFromEditor
  onCreated: (id: ScheduleRecord['id']) => void
  onClose: () => void
  onRule?: () => void
  t: Translator
}) {
  const formId = useId()
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [condition, setCondition] = useState('')
  const [session, setSession] = useState('')
  const [retrySession, setRetrySession] = useState<SessionId>()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [failure, setFailure] = useState<Extract<ScheduleEditorResult, { code: string }>['code']>()
  const [timing, setTiming] = useState<Timing>(() => ({
    frequency: 'weekdays', time: '09:00', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    date: '', selectedDays: [1], interval: '60', expression: '',
  }))
  const [refused, setRefused] = useState(false)
  const [initialTiming] = useState(timing)
  const dirty = title !== '' || prompt !== '' || condition !== '' || session !== ''
    || JSON.stringify(timing) !== JSON.stringify(initialTiming)
  const changeTiming = (patch: Partial<Timing>): void => { setTiming(current => ({ ...current, ...patch })) }
  // Dismissal keeps an unsaved draft; only Cancel discards it.
  const close = (): false | void => {
    if (savingRef.current) return false
    if (dirty) {
      setRefused(true)
      return false
    }
    onClose()
  }
  const save = async (): Promise<void> => {
    if (savingRef.current || failure === 'unconfirmed') return
    if (title.trim() === '' || prompt.trim() === '' || (timing.frequency === 'weekly' && timing.selectedDays.length === 0)) {
      setFailure('invalid')
      return
    }
    const target = session === '' ? retrySession : sessions.find(item => item.id === session)?.id
    if (session !== '' && target === undefined) {
      setFailure('unavailable')
      return
    }
    savingRef.current = true
    setSaving(true)
    setFailure(undefined)
    let outcome: ScheduleEditorResult
    try {
      outcome = await onCreate(scheduleInput(title, composeScheduleInstruction(condition.trim(), prompt), timing), target)
    } catch {
      outcome = { code: 'unconfirmed' }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
    if ('record' in outcome) {
      onCreated(outcome.record.id)
      return
    }
    if (session === '') setRetrySession(outcome.sessionId)
    setFailure(outcome.code)
  }
  const clock = timing.frequency !== 'interval' && timing.frequency !== 'cron'
  const when = [t(frequencies[timing.frequency]), clock ? timing.time : ''].filter(Boolean).join(' ')
  return <Sheet open className={css.sheet ?? ''} title={t('editor.new')} description={t('editor.description')}
    closeLabel={t('detail.close')} onClose={close}
    footer={<div className={css.footer}>
      <Button type="button" disabled={saving} onClick={() => { onClose() }}>{t('rule.cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={saving || failure === 'unconfirmed'}>
        {t(saving ? 'rule.saving' : 'editor.create')}
      </Button>
    </div>}>
    <form id={formId} className={css.form} onSubmit={(event) => { event.preventDefault(); void save() }}>
      <ScheduleEditorPreview when={when} instruction={prompt} t={t} />
      {refused && dirty ? <p role="status">{t('drawer.unsaved')}</p> : null}
      {failure === undefined ? null : (
        <ErrorBar onDismiss={failure === 'unconfirmed' ? undefined : () => { setFailure(undefined) }}>
          {t(creationFailure[failure])}
        </ErrorBar>
      )}
      <fieldset disabled={saving} className={css.fields}>
        <label className={css.field}>
          <span>{t('editor.name')}</span>
          <Input required maxLength={120} placeholder={t('editor.namePlaceholder')} value={title}
            onChange={(event) => { setTitle(event.target.value) }} />
        </label>
        {onRule === undefined ? null : <div className={css.field}>
          <span>{t('typeFilter.label')}</span>
          <div className={css.kind}>
            <Button type="button" aria-pressed="true">{t('typeFilter.tasks')}</Button>
            <Button type="button" onClick={() => { if (dirty) setRefused(true); else onRule() }}>{t('editor.rule')}</Button>
          </div>
        </div>}
        <ScheduleEditorSection number={1} title={t('editor.when')}>
          <div className={css.timingRow}>
            <select className={css.control} aria-label={t('editor.frequency')} value={timing.frequency} onChange={(event) => {
              const choice = event.target.value
              if (choice === 'weekdays' || choice === 'daily' || choice === 'weekly' || choice === 'once'
                || choice === 'interval' || choice === 'cron') changeTiming({ frequency: choice })
            }}>
              {Object.entries(frequencies).map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
            </select>
            {clock ? <input className={css.control} type="time" required aria-label={t('timing.time')} value={timing.time}
              onChange={(event) => { changeTiming({ time: event.target.value }) }} /> : null}
          </div>
          {timing.frequency === 'once' && <input className={css.control} type="date" required aria-label={t('timing.date')}
            value={timing.date} onChange={(event) => { changeTiming({ date: event.target.value }) }} />}
          {timing.frequency === 'weekly' && <div className={css.dayGroup} role="group" aria-label={t('rule.weekly')}>
            {weekdays.map(day => <Button key={day} size="sm" variant={timing.selectedDays.includes(day) ? 'secondary' : 'ghost'}
              aria-pressed={timing.selectedDays.includes(day)} onClick={() => {
                changeTiming({ selectedDays: timing.selectedDays.includes(day)
                  ? timing.selectedDays.filter(value => value !== day) : [...timing.selectedDays, day] })
              }}>{t(`frequency.weekday.${day}`)}</Button>)}
          </div>}
          {timing.frequency === 'interval' && <Input required type="number" min={1} step={1}
            aria-label={t('editor.interval')} value={timing.interval}
            onChange={(event) => { changeTiming({ interval: event.target.value }) }} />}
          {timing.frequency === 'cron' && <Input required aria-label={t('editor.cron')} value={timing.expression}
            onChange={(event) => { changeTiming({ expression: event.target.value }) }} />}
          {timing.frequency !== 'interval' && <label className={css.field}>
            <span>{t('timing.zone')}</span>
            <Input required value={timing.timeZone} onChange={(event) => { changeTiming({ timeZone: event.target.value }) }} />
          </label>}
        </ScheduleEditorSection>
        <ScheduleEditorSection number={2} title={t('editor.onlyWhen')}>
          <Input aria-label={t('editor.onlyWhen')} placeholder={t('editor.conditionPlaceholder')} value={condition}
            onChange={(event) => { setCondition(event.target.value) }} />
          {condition === '' ? null : <p>{t('editor.conditionHelp')}</p>}
        </ScheduleEditorSection>
        <ScheduleEditorSection number={3} title={t('editor.what')}>
          <textarea className={css.control} required aria-label={t('detail.instruction')} value={prompt}
            placeholder={t('editor.instructionPlaceholder')} onChange={(event) => { setPrompt(event.target.value) }} />
          <p className={css.value}>{t('editor.sendToSession')}</p>
        </ScheduleEditorSection>
        <ScheduleEditorSection number={4} title={t('editor.who')}>
          <select className={css.control} aria-label={t('editor.session')} value={session} onChange={(event) => {
            setSession(event.target.value)
            if (failure !== 'unconfirmed') setFailure(undefined)
          }}>
            <option value="">{t('editor.newSession')}</option>
            {sessions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <p>{t('editor.sessionHelp')}</p>
        </ScheduleEditorSection>
      </fieldset>
    </form>
  </Sheet>
}
