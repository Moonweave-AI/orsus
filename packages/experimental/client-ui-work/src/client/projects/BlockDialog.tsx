/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Create or edit dialog of a calendar block: focus time, an event, or a planned agent run. */

import { useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, ExternalLink, Play, Square, Trash2, TriangleAlert } from 'lucide-react'
import { QuietField, SettingsDialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { fmtHour } from './CalendarView.tsx'
import { discardLabels } from './Flows.tsx'
import { StatusIcon, Who } from './parts.tsx'
import { useFmtDate, useL, useName, usePersonOf, useT, useWork, type Block, type Task } from './model.tsx'
import css from './projects.module.css'

const { Button, IconButton, Segmented, Picker, SelectMenu, SettingRow, cx } = lab
const KINDS = ['focus', 'meeting', 'run'] as const

/** Props of {@link BlockDialog}. */
export interface BlockDialogProps {
  block: Block
  /** Every block of the calendar, for overlap and stale checks. */
  others: readonly Block[]
  tasks: readonly Task[]
  onSave: (block: Block) => void
  onDelete?: () => void
  onDuplicate?: (block: Block) => void
  onOpenTask?: () => void
  onClose: () => void
  isNew: boolean
}

/**
 * Create or edit a time block. Overlap with the same owner is a warning. A run that is running or done is history
 * and opens read-only. `stale` shows when someone else changed the block while the dialog was open.
 * @param props - the block, its siblings and handlers.
 * @returns the dialog.
 */
export function BlockDialog({ block, others, tasks, onSave, onDelete, onDuplicate, onOpenTask, onClose, isNew }: BlockDialogProps) {
  const t = useT(); const l = useL(); const nm = useName(); const personOf = usePersonOf(); const work = useWork(); const fmt = useFmtDate()
  const me = work.actor
  const agents = work.people.filter(p => p.kind === 'agent')
  const [b, setBlock] = useState<Block>(block)
  /** Merge a patch; an `undefined` value removes the optional field. */
  const setB = (patch: { [K in keyof Block]?: Block[K] | undefined }): void => {
    const next: Block = { ...b }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) Reflect.deleteProperty(next, key)
      else Object.assign(next, { [key]: value })
    }
    setBlock(next)
  }
  const [title, setTitle] = useState(block.title[0])
  const [showErr, setShowErr] = useState(false)
  const live = others.find(o => o.id === block.id)
  const changed = !isNew && live !== undefined && (live.day !== block.day || live.from !== block.from || live.to !== block.to || live.who !== block.who) ? live : undefined
  const history = b.kind === 'run' && (b.state === 'running' || b.state === 'done')
  const kindL = { focus: t('cal.focus2'), run: t('cal.agentRun'), meeting: t('cal.event') }
  const slots = Array.from({ length: 26 }, (_, i) => 8 + i / 2)
  const day = (n: number): string => fmt(n, { weekday: 'short', month: 'short', day: 'numeric' })
  const agent = b.kind === 'run' ? personOf(b.who) : undefined
  const linkedTitle = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)?.title[0]
  const effTitle = title.trim() !== '' ? title.trim() : agent === undefined ? '' : `${nm(agent)}: ${linkedTitle ?? t('cal.run2')}`
  const errs: string[] = []
  if (effTitle === '') errs.push(t('cal.addATitle'))
  if (b.to <= b.from) errs.push(t('cal.theEndMustBeAfter'))
  if (b.kind === 'run' && agent?.kind !== 'agent') errs.push(t('cal.chooseTheAgentThatRuns'))
  if (effTitle.length > 120) errs.push(t('cal.titlesAreLimitedToCharacters'))
  const clash = others.filter(o => o.id !== b.id && o.day === b.day && o.who === b.who && o.from < b.to && b.from < o.to)
  const save = (): void => {
    setShowErr(true)
    if (errs.length > 0) return
    onSave({ ...b, title: [effTitle, effTitle] })
    onClose()
  }
  const hourMenu = (value: number, set: (n: number) => void, label: string) => (
    <span style={{ width: 96 }}><SelectMenu<string> value={`${value}`} size="sm" matchWidth={false} numberKeys={false} ariaLabel={label} options={slots.map(h => ({ id: `${h}`, label: fmtHour(h) }))} onChange={(h) => { set(Number(h)) }} /></span>
  )
  const open = tasks.filter(x => x.status !== 'done' && x.status !== 'canceled')
  const linked = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)
  const dirty = title !== block.title[0] || JSON.stringify(b) !== JSON.stringify(block)
  const pickTask = (
    <Picker<string> value={[b.task ?? 'none']} onChange={(v) => { if (v[0] !== undefined) setB({ ...(v[0] === 'none' ? { task: undefined } : { task: v[0] }) }) }} searchable ariaLabel={t('cal.linkedTask')} width={320} searchPlaceholder={t('cal.searchTasks')}
      options={[{ id: 'none', label: t('cal.noLinkedTask') }, ...open.slice(0, 40).map(x => ({ id: x.id, label: l(x.title), sub: x.id, art: <StatusIcon status={x.status} size={14} /> }))]}
      trigger={({ ref, onClick, open: isOpen }) => (
        <Button ref={ref} v="ghost" size="sm" disabled={history} aria-expanded={isOpen} onClick={onClick} style={{ maxWidth: 260 }}>
          {linked === undefined ? t('cal.noLinkedTask') : <><StatusIcon status={linked.status} size={14} /><span className={css['trunc']}>{l(linked.title)}</span></>}
        </Button>
      )} />
  )
  return (
    <SettingsDialog title={isNew ? t('cal.newTimeBlock3') : history ? t('cal.agentRun') : t('cal.editTimeBlock')} closeLabel={t('cal.close')} onClose={onClose} size="md"
      dirty={dirty && !history} discard={discardLabels(t)}
      footer={(
        <>
          {onDelete !== undefined && !history && <Button v="danger-text" icon={Trash2} onClick={() => { onDelete(); onClose() }}>{b.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries')}</Button>}
          {onDuplicate !== undefined && !isNew && !history && <Button v="ghost" icon={Copy} onClick={() => { onDuplicate(b); onClose() }}>{t('cal.duplicateToNextDay')}</Button>}
          <span className={css['grow']} />
          {onOpenTask !== undefined && <Button v="ghost" icon={ExternalLink} onClick={() => { onOpenTask(); onClose() }}>{t('cal.openTask')}</Button>}
          <Button v="ghost" onClick={onClose}>{history ? t('cal.close') : t('cal.cancel')}</Button>
          {!history && <Button v="primary" onClick={save}>{changed !== undefined ? t('cal.saveAnyway') : t('cal.save')}</Button>}
        </>
      )}>
      {changed !== undefined && <div className={css['banner']} data-v="warning" role="alert"><TriangleAlert size={16} />{t('cal.changedThisBlockWhileYou', { p1: nm(personOf(changed.by)) || t('cal.someone'), p2: day(changed.day), p3: fmtHour(changed.from), p4: fmtHour(changed.to) })}</div>}
      {history && (
        <div className={css['banner']} data-v="info" role="status"><Play size={16} />{b.state === 'running' ? t('cal.isRunningNowThisBlock', { p1: nm(agent) }) : t('cal.thisRecordsAFinishedRun')}<span className={css['grow']} />
          <Button size="xs" v="ghost" icon={Square} disabled>{b.state === 'running' ? t('cal.stopRun') : t('cal.openSession')}</Button>
        </div>
      )}
      <SettingRow label={t('cal.title')} control={<QuietField autoFocus value={title} disabled={history} onChange={setTitle} label={t('cal.title')} invalid={showErr && effTitle === ''} maxLength={140} width={280} placeholder={agent === undefined ? t('cal.blockTitle') : effTitle || t('cal.runTitleAutoIfEmpty')} />} />
      <SettingRow label={t('cal.type')} control={<Segmented variant="light" aria-label={t('cal.type')} value={b.kind} onChange={(k) => { if (!history) setB({ kind: k, who: k === 'run' ? (agents.find(a => a.id === b.who)?.id ?? agents[0]?.id ?? null) : me, state: k === 'run' ? 'planned' : undefined }) }} items={KINDS.map(k => ({ id: k, label: kindL[k] }))} />} />
      {b.kind === 'run' && (
        <SettingRow label={t('cal.agent')} control={(
          <Picker<string> value={b.who === null ? [] : [b.who]} onChange={(v) => { if (v[0] !== undefined) setB({ who: v[0] }) }} ariaLabel={t('cal.agent')} width={240}
            options={agents.map(a => ({ id: a.id, label: nm(a), art: <Who id={a.id} size={16} /> }))}
            trigger={({ ref, onClick, open: isOpen }) => <Button ref={ref} v="ghost" size="sm" disabled={history} aria-expanded={isOpen} onClick={onClick}><Who id={b.who} size={16} />{nm(personOf(b.who))}</Button>} />
        )} />
      )}
      <SettingRow label={t('cal.task')} control={pickTask} />
      <SettingRow label={t('cal.date')} control={(
        <div className={cx(css['row'], css['gap1'])}>
          <IconButton icon={ChevronLeft} size="xs" disabled={history} label={t('cal.previousDay')} onClick={() => { setB({ day: b.day - 1 }) }} />
          <span className={cx(css['t-ui-reg'], css['c1'], css['tnum'])} style={{ minWidth: 110, textAlign: 'center' }}>{day(b.day)}</span>
          <IconButton icon={ChevronRight} size="xs" disabled={history} label={t('cal.nextDay')} onClick={() => { setB({ day: b.day + 1 }) }} />
        </div>
      )} />
      <SettingRow label={t('cal.time')} control={<div className={cx(css['row'], css['gap2'])}>{hourMenu(b.from, (n) => { setB({ from: n, to: Math.max(b.to, n + 0.5) }) }, t('cal.start'))}<span className={css['c3']}>–</span>{hourMenu(b.to, (n) => { setB({ to: n }) }, t('cal.end'))}</div>} />
      <SettingRow label={t('cal.repeat')} {...(b.repeat === undefined ? {} : { desc: t('cal.changesApplyToTheWhole') })} control={(
        <SelectMenu<string> quiet value={b.repeat ?? 'never'} ariaLabel={t('cal.repeat')} onChange={(k) => { if (!history) setB({ repeat: k === 'weekly' || k === 'weekdays' ? k : undefined }) }}
          options={[{ id: 'never', label: t('cal.never') }, { id: 'weekly', label: t('cal.weekly') }, { id: 'weekdays', label: t('cal.weekdays') }]} />
      )} />
      {!isNew && block.by !== undefined && block.by !== me && <p className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])} style={{ margin: 0 }}>{t('cal.addedBy2')} {nm(personOf(block.by))}</p>}
      {showErr && errs.map(e => <p key={e} className={cx(css['t-caption'], css['pj-perr'])} style={{ margin: 0 }} role="alert"><TriangleAlert size={12} />{e}</p>)}
      {errs.length === 0 && clash[0] !== undefined && <div className={css['banner']} data-v="warning"><TriangleAlert size={16} />{t('cal.overlapsYouCanStillSave', { p1: clash[0].title[0] })}</div>}
    </SettingsDialog>
  )
}
