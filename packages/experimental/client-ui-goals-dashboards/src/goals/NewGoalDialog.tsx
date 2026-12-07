/** New Goal dialog built on CreateDialog: title, description, owner/due/participants pills, and optional first KR. */
import { useState, type ReactNode } from 'react'
import {
  CreateDialog, IconCalendarOutlineRegular, IconCheckOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular,
  PropertyPill, QuietField, lab,
} from '@moonweaveai/cantilune-client-ui-primitives'
import { isoDateOf, type GoalsTranslate } from './model.ts'
import css from './Goals.module.css'

/** One person or agent selectable as an owner or participant. */
export interface GoalPersonOption {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
}

/** Input emitted when the user submits {@link NewGoalDialog}. */
export interface NewGoalDraft {
  readonly title: string
  readonly desc: string
  readonly owner: string | null
  readonly people: readonly string[]
  readonly end: string
  readonly kr: string
  readonly start: number
  readonly target: number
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
  const [end, setEnd] = useState(() => isoDateOf(now + 90 * 86_400_000))
  const [kr, setKr] = useState('')
  const [from, setFrom] = useState('0')
  const [to, setTo] = useState('100')
  const [err, setErr] = useState(false)
  const [more, setMore] = useState(false)

  const candidates = people.filter(person => person.id !== owner)
  const ownerPerson = people.find(person => person.id === owner)
  const trimmed = title.trim()
  const dup = trimmed !== '' && existingTitles.some(other => other.trim().toLowerCase() === trimmed.toLowerCase())
  const todayIso = isoDateOf(now)
  const late = end === '' || end < todayIso
  const startNum = Number.parseFloat(from)
  const targetNum = Number.parseFloat(to)
  const krBad = kr.trim() !== '' && (!Number.isFinite(startNum) || !Number.isFinite(targetNum) || startNum === targetNum)
  const problem = err && trimmed === ''
    ? t('new.errTitle')
    : err && late
      ? t('new.errDate')
      : err && krBad
        ? t('new.errKr')
        : dup
          ? t('new.dupWarn')
          : undefined

  const submit = (): void => {
    if (trimmed === '' || late || krBad) { setErr(true); return }
    void onCreate({
      title: trimmed,
      desc: desc.trim(),
      owner,
      people: picked.filter(id => id !== owner),
      end,
      kr: kr.trim(),
      start: Number.isFinite(startNum) ? startNum : 0,
      target: Number.isFinite(targetNum) ? targetNum : 100,
    }).then((ok) => {
      if (!ok) return
      if (more) { setTitle(''); setDesc(''); setKr(''); setErr(false) }
      else onClose()
    })
  }

  const dirty = title !== '' || desc !== '' || kr !== '' || picked.length > 0
  return (
    <CreateDialog
      heading={t('newGoal')}
      context={<span className={`${css.caption} ${css.c3}`}>{t('panel')}</span>}
      title={title}
      onTitle={(value) => { setTitle(value); setErr(false) }}
      titlePlaceholder={t('goalTitle.placeholder')}
      titleLabel={t('goalTitle')}
      {...problem === undefined ? {} : { titleError: problem }}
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
          <lab.Dropdown align="start" width={240} label={t('owner')}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill ref={ref}
                icon={ownerPerson === undefined
                  ? <lab.I icon={IconUserOutlineRegular} size={14} />
                  : <lab.Avatar kind={ownerPerson.kind} name={ownerPerson.name} size={16} />}
                label={t('owner')} placeholder={t('owner')} aria-expanded={open} onClick={onClick}>
                {ownerPerson?.name}
              </PropertyPill>
            )}>
            {close => people.map(person => (
              <button key={person.id} type="button" role="menuitemradio" aria-checked={owner === person.id}
                className={css.menuItem}
                onClick={() => {
                  setOwner(person.id)
                  setPicked(prev => prev.filter(id => id !== person.id))
                  close()
                }}>
                <lab.Avatar kind={person.kind} name={person.name} size={16} />
                <span className={`${css.grow} ${css.trunc}`}>{person.name}</span>
                {person.kind === 'agent' && <lab.Badge v="outline">{t('agent')}</lab.Badge>}
                {owner === person.id && <IconCheckOutlineRegular size={14} />}
              </button>
            ))}
          </lab.Dropdown>
          <lab.Dropdown align="start" width={220} label={t('endDate')}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill ref={ref} icon={<lab.I icon={IconCalendarOutlineRegular} size={14} />} label={t('endDate')} placeholder={t('endDate')} aria-expanded={open} onClick={onClick}>
                {end}
              </PropertyPill>
            )}>
            {() => (
              <div className={css.pq}>
                <input type="date" className={css.dateInput} aria-label={t('endDate')} value={end}
                  onChange={(event) => { setEnd(event.target.value); setErr(false) }} />
              </div>
            )}
          </lab.Dropdown>
          <lab.Dropdown align="start" width={240} label={t('participants')}
            trigger={({ ref, onClick, open }) => (
              <PropertyPill ref={ref} icon={<lab.I icon={IconUsersOutlineRegular} size={14} />} label={t('participants')} placeholder={t('participants')} aria-expanded={open} onClick={onClick}>
                {picked.length > 0 ? t('participants.count', { count: picked.length }) : undefined}
              </PropertyPill>
            )}>
            {() => candidates.map(person => (
              <button key={person.id} type="button" role="menuitemcheckbox" aria-checked={picked.includes(person.id)}
                className={css.menuItem}
                onClick={() => {
                  setPicked(prev => prev.includes(person.id) ? prev.filter(id => id !== person.id) : [...prev, person.id])
                }}>
                <lab.Avatar kind={person.kind} name={person.name} size={16} />
                <span className={`${css.grow} ${css.trunc}`}>{person.name}</span>
                {person.kind === 'agent' && <lab.Badge v="outline">{t('agent')}</lab.Badge>}
                {picked.includes(person.id) && <IconCheckOutlineRegular size={14} />}
              </button>
            ))}
          </lab.Dropdown>
        </>
      )}>
      <div className={css.nkr}>
        <span className={css.nkrLabel}>{t('new.firstKr')}</span>
        <div className={`${css.row} ${css.gap2}`}>
          <div className={css.grow}>
            <QuietField size="sm" value={kr} onChange={setKr} label={t('result.name')} placeholder={t('new.firstKrPlaceholder')} />
          </div>
          <QuietField size="sm" width={64} value={from} onChange={setFrom} label={t('result.start')} />
          <span className={css.c3}>→</span>
          <QuietField size="sm" width={64} value={to} onChange={setTo} label={t('result.target')} />
        </div>
      </div>
      <span className={css.goalDialogScale} hidden />
    </CreateDialog>
  )
}
