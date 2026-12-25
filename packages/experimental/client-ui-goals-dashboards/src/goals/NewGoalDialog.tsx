/** New Goal dialog built on CreateDialog: title, description, owner/start/due/participants pills, and optional first KR. */
import { useState, type ReactNode } from 'react'
import {
  CreateDialog, IconCalendarOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular,
  PropertyPill, QuietField, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { isoDateOf, type GoalsTranslate } from './model.ts'
import css from './Goals.module.css'

/** One person or agent selectable as an owner or participant. */
export interface GoalPersonOption {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
  readonly avatar?: string | undefined
}

/** Input emitted when the user submits {@link NewGoalDialog}. */
export interface NewGoalDraft {
  readonly title: string
  readonly desc: string
  readonly owner: string | null
  readonly people: readonly string[]
  readonly start?: string | undefined
  readonly end: string
  readonly kr: string
  readonly krStart: number
  readonly target: number
  readonly unit?: string | undefined
}

/** Props of {@link NewGoalDialog}. */
export interface NewGoalDialogProps {
  readonly t: GoalsTranslate
  readonly people: readonly GoalPersonOption[]
  readonly defaultOwner: string | null
  readonly existingTitles: readonly string[]
  readonly now: number
  readonly onClose: () => void
  readonly onCreate: (draft: NewGoalDraft) => Promise<boolean>
}

/** Days a quarter must still have for a new goal to default to its end. */
const MIN_DAYS_LEFT = 14

/**
 * Default due date of a new goal: the end of the current calendar quarter, or of the next one when the current quarter
 * ends within two weeks.
 * @param now - current epoch milliseconds.
 * @returns the date as `YYYY-MM-DD` in the same calendar as {@link isoDateOf}.
 */
export function defaultGoalEnd(now: number): string {
  const [year, month] = isoDateOf(now + MIN_DAYS_LEFT * 86_400_000).split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, Math.ceil(month / 3) * 3, 0)).toISOString().slice(0, 10)
}

/**
 * Render the New Goal creation dialog.
 * @param props - copy, selectable people, default owner, duplicate titles, current clock, and callbacks.
 * @returns the CreateDialog element.
 */
export function NewGoalDialog({ t, people, defaultOwner, existingTitles, now, onClose, onCreate }: NewGoalDialogProps): ReactNode {
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [owner, setOwner] = useState<string | null>(defaultOwner)
  const [picked, setPicked] = useState<string[]>([])
  const [startDate, setStartDate] = useState('')
  const [end, setEnd] = useState(() => defaultGoalEnd(now))
  const [kr, setKr] = useState('')
  const [from, setFrom] = useState('0')
  const [to, setTo] = useState('100')
  const [unit, setUnit] = useState('')
  const [err, setErr] = useState(false)
  const [more, setMore] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const candidates = people.filter(person => person.id !== owner)
  const ownerPerson = people.find(person => person.id === owner)
  const trimmed = title.trim()
  const dup = trimmed !== '' && existingTitles.some(other => other.trim().toLowerCase() === trimmed.toLowerCase())
  const todayIso = isoDateOf(now)
  const late = end === '' || end < todayIso
  const invertedRange = startDate !== '' && end !== '' && startDate > end
  const startNum = Number.parseFloat(from)
  const targetNum = Number.parseFloat(to)
  const krBad = kr.trim() !== '' && (!Number.isFinite(startNum) || !Number.isFinite(targetNum) || startNum === targetNum)
  const problem = err && trimmed === ''
    ? t('new.errTitle')
    : err && late
      ? t('new.errDate')
      : err && invertedRange
        ? t('new.errStartAfterEnd')
        : err && krBad
          ? t('new.errKr')
          : dup
            ? t('new.dupWarn')
            : undefined

  const submit = (): void => {
    if (submitting) return
    if (trimmed === '' || late || invertedRange || krBad) { setErr(true); return }
    setSubmitting(true)
    void onCreate({
      title: trimmed,
      desc: desc.trim(),
      owner,
      people: picked.filter(id => id !== owner),
      ...(startDate === '' ? {} : { start: startDate }),
      end,
      kr: kr.trim(),
      krStart: Number.isFinite(startNum) ? startNum : 0,
      target: Number.isFinite(targetNum) ? targetNum : 100,
      ...(unit.trim() === '' ? {} : { unit: unit.trim() }),
    }).then((ok) => {
      if (!ok) return
      if (more) { setTitle(''); setDesc(''); setKr(''); setUnit(''); setErr(false) }
      else onClose()
    }).finally(() => { setSubmitting(false) })
  }

  const dirty = title !== '' || desc !== '' || kr !== '' || picked.length > 0 || startDate !== ''
  return (
    <CreateDialog
      heading={t('newGoal')}
      context={<span className={css.metaMuted}>{t('panel')}</span>}
      title={title}
      onTitle={(value) => { setTitle(value); setErr(false) }}
      titlePlaceholder={t('goalTitle.placeholder')}
      titleLabel={t('goalTitle')}
      {...(problem === undefined ? {} : { titleError: problem })}
      desc={desc}
      onDesc={setDesc}
      descPlaceholder={t('goalDesc.createPlaceholder')}
      descLabel={t('goalDesc')}
      more={more}
      onMore={setMore}
      moreLabel={t('createMore')}
      createLabel={t('create')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      onCreate={submit}
      disabled={submitting}
      onClose={onClose}
      dirty={dirty}
      discard={{
        title: t('discard.title'),
        body: t('discard.body'),
        confirm: t('discard.confirm'),
        cancel: t('discard.cancel'),
      }}
      pills={(
        <>
          <kit.PersonPicker
            people={people}
            value={owner}
            allowUnassigned
            unassignedLabel={t('owner.none')}
            ariaLabel={t('owner')}
            agentBadgeLabel={t('agent')}
            onChange={(nextOwner) => {
              setOwner(nextOwner)
              if (nextOwner !== null) setPicked(prev => prev.filter(id => id !== nextOwner))
            }}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill
                ref={ref}
                icon={ownerPerson === undefined
                  ? <kit.I icon={IconUserOutlineRegular} size={14} />
                  : (
                    <kit.PersonAvatar
                      id={ownerPerson.id}
                      kind={ownerPerson.kind}
                      name={ownerPerson.name}
                      avatar={ownerPerson.avatar}
                      size={16}
                    />
                  )}
                {...(ownerPerson === undefined ? { variant: 'add' as const } : { chevron: true })}
                label={t('owner')}
                placeholder={t('owner')}
                aria-expanded={open}
                onClick={onClick}
              >
                {ownerPerson?.name}
              </PropertyPill>
            )}
          />
          <kit.Dropdown
            align="start"
            width={220}
            label={t('startDate')}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill
                ref={ref}
                icon={<kit.I icon={IconCalendarOutlineRegular} size={14} />}
                {...(startDate !== '' ? {} : { variant: 'add' as const })}
                label={t('startDate')}
                placeholder={t('startDate')}
                aria-expanded={open}
                onClick={onClick}
              >
                {startDate || undefined}
              </PropertyPill>
            )}
          >
            {() => (
              <div className={css.pq}>
                <input
                  type="date"
                  className={css.dateInput}
                  aria-label={t('startDate')}
                  value={startDate}
                  onChange={(event) => { setStartDate(event.target.value); setErr(false) }}
                />
              </div>
            )}
          </kit.Dropdown>
          <kit.Dropdown
            align="start"
            width={220}
            label={t('endDate')}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill
                ref={ref}
                icon={<kit.I icon={IconCalendarOutlineRegular} size={14} />}
                {...(end !== '' ? {} : { variant: 'add' as const })}
                label={t('endDate')}
                placeholder={t('endDate')}
                aria-expanded={open}
                onClick={onClick}
              >
                {end}
              </PropertyPill>
            )}
          >
            {() => (
              <div className={css.pq}>
                <input
                  type="date"
                  className={css.dateInput}
                  aria-label={t('endDate')}
                  value={end}
                  onChange={(event) => { setEnd(event.target.value); setErr(false) }}
                />
              </div>
            )}
          </kit.Dropdown>
          <kit.PersonPicker
            multiple
            people={candidates}
            value={picked}
            ariaLabel={t('participants')}
            agentBadgeLabel={t('agent')}
            onChange={setPicked}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill
                ref={ref}
                icon={<kit.I icon={IconUsersOutlineRegular} size={14} />}
                {...(picked.length > 0 ? {} : { variant: 'add' as const })}
                label={t('participants')}
                placeholder={t('participants')}
                aria-expanded={open}
                onClick={onClick}
              >
                {picked.length > 0 ? t(picked.length === 1 ? 'participants.countOne' : 'participants.count', { count: picked.length }) : undefined}
              </PropertyPill>
            )}
          />
        </>
      )}
    >
      <div className={css.nkr}>
        <span className={css.nkrLabel}>{t('new.firstKr')}</span>
        <div className={css.nkrRow}>
          <div className={css.grow}>
            <QuietField size="sm" value={kr} onChange={setKr} label={t('result.name')} placeholder={t('new.firstKrPlaceholder')} />
          </div>
          <QuietField size="sm" width={64} value={from} onChange={setFrom} label={t('result.start')} />
          <span className={css.metaMuted}>→</span>
          <QuietField size="sm" width={64} value={to} onChange={setTo} label={t('result.target')} />
          <QuietField size="sm" width={56} value={unit} maxLength={6} onChange={setUnit} label={t('result.unit')} placeholder={t('result.unitPlaceholder')} />
        </div>
      </div>
    </CreateDialog>
  )
}
