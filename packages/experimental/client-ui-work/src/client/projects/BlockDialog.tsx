/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Create or edit dialog of a calendar block: focus time, an event, or a planned agent run. */

import { useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, ExternalLink, Play, Square, Trash2, TriangleAlert } from 'lucide-react'
import { QuietField, SettingsDialog, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { fmtHour } from './CalendarView.tsx'
import { discardLabels } from './Flows.tsx'
import { StatusIcon, Who } from './parts.tsx'
import { actions, displayBlockTitle, storeResultError, useDo, useFmtDate, useL, useName, usePersonOf, useT, useWork, type Block, type Result, type Task } from './model.tsx'
import css from './projects.module.css'

const { IconButton, Segmented, Picker, SelectMenu, SettingRow, cx } = kit
const KINDS = ['focus', 'meeting', 'run'] as const

/** Props of {@link BlockDialog}. */
export interface BlockDialogProps {
  block: Block
  /** Every block of the calendar, for overlap and stale checks. */
  others: readonly Block[]
  tasks: readonly Task[]
  onSave: (block: Block) => Promise<Result | undefined> | Result | void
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
  const t = useT(); const l = useL(); const nm = useName(); const personOf = usePersonOf(); const work = useWork(); const fmt = useFmtDate(); const dx = useDo()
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
  const initialTitle = displayBlockTitle(block)
  const [title, setTitle] = useState(initialTitle)
  const [showErr, setShowErr] = useState(false)
  const [saveErr, setSaveErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const live = others.find(o => o.id === block.id)
  const changed = !isNew && live !== undefined && (live.day !== block.day || live.from !== block.from || live.to !== block.to || live.who !== block.who) ? live : undefined
  const history = b.kind === 'run' && (b.state === 'running' || b.state === 'done')
  const kindL = { focus: t('cal.focus2'), run: t('cal.agentRun'), meeting: t('cal.event') }
  const slots = Array.from({ length: 26 }, (_, i) => 8 + i / 2)
  const day = (n: number): string => fmt(n, { weekday: 'short', month: 'short', day: 'numeric' })
  const agent = b.kind === 'run' ? personOf(b.who) : undefined
  const linkedTitle = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)?.title[0]
  const effTitle = title.trim() !== '' ? title.trim() : b.sessionTitle ?? (agent === undefined ? '' : `${nm(agent)}: ${linkedTitle ?? t('cal.run2')}`)
  const errs: string[] = []
  if (effTitle === '') errs.push(t('cal.addATitle'))
  if (b.to <= b.from) errs.push(t('cal.theEndMustBeAfter'))
  if (b.kind === 'run' && agent?.kind !== 'agent') errs.push(t('cal.chooseTheAgentThatRuns'))
  if (effTitle.length > 120) errs.push(t('cal.titlesAreLimitedToCharacters'))
  const clash = others.filter(o => o.id !== b.id && o.day === b.day && o.who === b.who && o.from < b.to && b.from < o.to)
  const save = (): void => {
    setShowErr(true)
    setSaveErr(null)
    if (errs.length > 0) return
    const result = onSave({ ...b, title: [effTitle, effTitle] })
    if (result !== undefined && typeof (result as PromiseLike<Result | undefined>).then === 'function') {
      setSaving(true)
      void Promise.resolve(result).then((res) => {
        setSaving(false)
        if (res === undefined || res.ok) onClose()
        else setSaveErr(storeResultError(res, t))
      })
      return
    }
    const syncRes = result as Result | undefined
    if (syncRes === undefined || syncRes.ok) onClose()
    else setSaveErr(storeResultError(syncRes, t))
  }
  const hourMenu = (value: number, set: (n: number) => void, label: string) => (
    <span style={{ width: 96 }}><SelectMenu<string> value={`${value}`} size="sm" matchWidth={false} numberKeys={false} ariaLabel={label} options={slots.map(h => ({ id: `${h}`, label: fmtHour(h) }))} onChange={(h) => { set(Number(h)) }} /></span>
  )
  const open = tasks.filter(x => x.status !== 'done' && x.status !== 'canceled')
  const linked = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)
  const dirty = title !== initialTitle || JSON.stringify(b) !== JSON.stringify(block)
  const pickTask = (
    <Picker<string> value={[b.task ?? 'none']} onChange={(v) => { const next = v[0]; setB({ ...(next === undefined || next === 'none' ? { task: undefined } : { task: next }) }) }} searchable ariaLabel={t('cal.linkedTask')} width={320} searchPlaceholder={t('cal.searchTasks')}
      options={[{ id: 'none', label: t('cal.noLinkedTask') }, ...open.slice(0, 40).map(x => ({ id: x.id, label: l(x.title), sub: x.id, art: <StatusIcon status={x.status} size={14} /> }))]}
      trigger={({ ref, onClick, open: isOpen }) => (
        <Button ref={ref} variant="ghost" size="sm" disabled={history} aria-expanded={isOpen} onClick={onClick} style={{ maxWidth: 260 }}>
          {linked === undefined ? t('cal.noLinkedTask') : <><StatusIcon status={linked.status} size={14} /><span className={css['trunc']}>{l(linked.title)}</span></>}
        </Button>
      )} />
  )
  const matchedRun = b.run === undefined ? undefined : work.runs.find(r => r.id === b.run)
  const blockSessionId = b.session ?? matchedRun?.session ?? linked?.sessionId
  const linkedSessionTitle = b.sessionTitle ?? matchedRun?.sessionTitle
  const openBlockSession = (overrides?: { readonly blockId?: string | undefined; readonly runId?: string | undefined; readonly sessionId?: string | undefined }): void => {
    const sessionId = overrides?.sessionId ?? blockSessionId
    const runId = overrides?.runId ?? b.run
    const blockId = overrides?.blockId ?? (isNew ? undefined : b.id)
    void work.openTaskSession?.({
      ...(b.who === null ? {} : { agent: b.who }),
      task: b.task ?? '',
      project: b.project ?? linked?.project ?? '',
      title: effTitle || b.title[0],
      ...(blockId === undefined ? {} : { blockId }),
      ...(runId === undefined ? {} : { runId }),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  const runNowAndOpen = (): void => {
    setShowErr(true)
    setSaveErr(null)
    if (errs.length > 0) return
    setSaving(true)
    void (async () => {
      try {
        let blockId: string | undefined = isNew ? undefined : b.id
        if (isNew) {
          const saved = await Promise.resolve(onSave({ ...b, title: [effTitle, effTitle], state: 'running' }))
          if (saved !== undefined && !saved.ok) {
            setSaveErr(storeResultError(saved, t))
            return
          }
          if (saved !== undefined && typeof saved.value === 'string') {
            blockId = saved.value
          }
        }
        const started = await dx.act(() => actions.startRun({
          ...(b.who === null ? {} : { agent: b.who }),
          ...(b.task === undefined ? {} : { task: b.task }),
          ...(b.project === undefined && linked?.project === undefined ? {} : { project: b.project ?? linked?.project }),
          title: effTitle,
          ...(blockSessionId === undefined ? {} : { session: blockSessionId }),
        }), { ok: t('runStarted') })
        if (!started.ok) {
          setSaveErr(storeResultError(started, t))
          return
        }
        const value = started.value
        const runId = value !== null && typeof value === 'object' && 'id' in value && typeof (value as { id?: unknown }).id === 'string'
          ? (value as { id: string }).id
          : undefined
        const sessionId = value !== null && typeof value === 'object' && 'session' in value && typeof (value as { session?: unknown }).session === 'string'
          ? (value as { session: string }).session
          : blockSessionId
        if (blockId !== undefined) {
          await dx.act(() => actions.updateBlock({
            id: blockId,
            patch: {
              state: 'running',
              ...(runId === undefined ? {} : { run: runId }),
              ...(sessionId === undefined ? {} : { session: sessionId }),
            },
          }))
        }
        openBlockSession({ blockId, runId, sessionId })
        onClose()
      } finally {
        setSaving(false)
      }
    })()
  }
  return (
    <SettingsDialog title={isNew ? t('cal.newTimeBlock3') : history ? t('cal.agentRun') : t('cal.editTimeBlock')} closeLabel={t('cal.close')} onClose={onClose} size="md"
      dirty={dirty && !history} discard={discardLabels(t)}
      footer={(
        <>
          {onDelete !== undefined && !history && <Button variant="danger-text" icon={<Trash2 size={16} />} onClick={() => { onDelete(); onClose() }}>{b.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries')}</Button>}
          {onDuplicate !== undefined && !isNew && !history && <Button variant="ghost" icon={<Copy size={16} />} onClick={() => { onDuplicate(b); onClose() }}>{t('cal.duplicateToNextDay')}</Button>}
          <span className={css['grow']} />
          {onOpenTask !== undefined && <Button variant="ghost" icon={<ExternalLink size={16} />} onClick={() => { onOpenTask(); onClose() }}>{t('cal.openTask')}</Button>}
          {b.kind === 'run' && !history && work.openTaskSession !== undefined && (
            blockSessionId !== undefined
              ? <Button variant="secondary" icon={<ExternalLink size={16} />} disabled={saving} onClick={() => { openBlockSession(); onClose() }}>{linkedSessionTitle !== undefined ? `${t('cal.openSession')} · ${linkedSessionTitle}` : t('cal.openLinkedSession')}</Button>
              : <Button variant="secondary" icon={<Play size={16} />} disabled={saving} onClick={runNowAndOpen}>{t('cal.runNowAndOpenSession')}</Button>
          )}
          {b.kind === 'run' && history && blockSessionId !== undefined && work.openTaskSession !== undefined && (
            <Button variant="primary" icon={<ExternalLink size={16} />} onClick={() => { openBlockSession(); onClose() }}>{linkedSessionTitle !== undefined ? `${t('cal.openSession')} · ${linkedSessionTitle}` : t('cal.openSession')}</Button>
          )}
          <Button variant="ghost" onClick={onClose}>{history ? t('cal.close') : t('cal.cancel')}</Button>
          {!history && <Button variant="primary" disabled={saving} onClick={save}>{changed !== undefined ? t('cal.saveAnyway') : t('cal.save')}</Button>}
        </>
      )}>
      <div className={css['pj-dialogForm']}>
        <span className={css['pj-dialogScale']} hidden />
        {saveErr !== null && <div className={css['banner']} data-v="danger" role="alert"><TriangleAlert size={16} />{saveErr}</div>}
        {changed !== undefined && <div className={css['banner']} data-v="warning" role="alert"><TriangleAlert size={16} />{t('cal.changedThisBlockWhileYou', { p1: nm(personOf(changed.by)) || t('cal.someone'), p2: day(changed.day), p3: fmtHour(changed.from), p4: fmtHour(changed.to) })}</div>}
        {history && (
          <div className={css['banner']} data-v="info" role="status"><Play size={16} />{b.state === 'running' ? t('cal.isRunningNowThisBlock', { p1: nm(agent) }) : t('cal.thisRecordsAFinishedRun')}<span className={css['grow']} />
            {b.state === 'running' && b.run !== undefined && (
              <Button size="xs" variant="ghost" icon={<Square size={14} />} onClick={() => { void dx.act(() => actions.stopRun({ id: b.run }), { ok: t('runStoppedToast'), onOk: onClose }) }}>{t('cal.stopRun')}</Button>
            )}
            {work.openTaskSession !== undefined && (
              <Button size="xs" variant="ghost" icon={<ExternalLink size={14} />} onClick={() => { openBlockSession(); onClose() }}>{t('cal.openLinkedSession')}</Button>
            )}
          </div>
        )}
        <SettingRow label={t('cal.title')} control={<QuietField autoFocus value={title} disabled={history} onChange={setTitle} label={t('cal.title')} invalid={showErr && effTitle === ''} maxLength={140} width={280} placeholder={agent === undefined ? t('cal.blockTitle') : effTitle} />} />
        <SettingRow label={t('cal.type')} control={<Segmented variant="light" aria-label={t('cal.type')} value={b.kind} onChange={(k) => { if (!history) setB({ kind: k, who: k === 'run' ? (agents.find(a => a.id === b.who)?.id ?? agents[0]?.id ?? null) : me, state: k === 'run' ? 'planned' : undefined }) }} items={KINDS.map(k => ({ id: k, label: kindL[k] }))} />} />
        {b.kind === 'run' && (
          <SettingRow label={t('cal.agent')} control={(
            <kit.PersonPicker
              people={agents.map(a => ({
                id: a.id,
                name: nm(a),
                kind: a.kind,
                ...(a.avatar === undefined ? {} : { avatar: a.avatar }),
                ...(a.online === true ? { online: true } : {}),
              }))}
              value={b.who}
              onChange={(nextId) => { setB({ who: nextId }) }}
              groupByKind={false}
              ariaLabel={t('cal.agent')}
              width={240}
              disabled={history}
              trigger={({ ref, onClick, open: isOpen }) => <Button ref={ref} variant="ghost" size="sm" disabled={history} aria-expanded={isOpen} onClick={onClick}><Who id={b.who} size={16} />{nm(personOf(b.who))}</Button>}
            />
          )} />
        )}
        <SettingRow label={t('cal.task')} control={pickTask} />
        {b.kind === 'run' && linkedSessionTitle !== undefined && (
          <SettingRow label={t('cal.openLinkedSession')} control={(
            work.openTaskSession !== undefined
              ? <Button variant="ghost" size="sm" icon={<ExternalLink size={16} />} onClick={() => { openBlockSession(); onClose() }} style={{ maxWidth: 260 }}><span className={css['trunc']}>{linkedSessionTitle}</span></Button>
              : <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'])} style={{ maxWidth: 260 }}>{linkedSessionTitle}</span>
          )} />
        )}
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
      </div>
    </SettingsDialog>
  )
}
