/**
 * Calendar-owned create and edit dialog for time blocks (focus time, meetings, and planned agent runs),
 * with recurring-aware conflict warnings, concurrent stale-edit warnings, and direct run/session controls.
 */

import { useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Ellipsis, ExternalLink, Play, Square, Trash2, TriangleAlert } from 'lucide-react'
import { Button, ConfirmDialog, QuietField, SettingsDialog, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { discardLabels } from '../projects/Flows.tsx'
import { StatusIcon, Who } from '../projects/parts.tsx'
import {
  actions,
  displayBlockTitle,
  storeResultError,
  useDo,
  useFmtDate,
  useL,
  useName,
  usePersonOf,
  useT,
  useWork,
  type Block,
  type Result,
  type Task,
} from '../projects/model.tsx'
import sharedCss from '../projects/projects.module.css'
import { effectiveBlockRunState } from './schedules.ts'
import { findOwnerConflicts, fmtHour } from './slots.ts'

const { IconButton, Segmented, Picker, SelectMenu, SettingRow, cx } = kit
const KINDS = ['focus', 'meeting', 'run'] as const

/** Props of {@link CalendarBlockDialog}. */
export interface CalendarBlockDialogProps {
  readonly block: Block
  readonly others: readonly Block[]
  readonly tasks: readonly Task[]
  readonly onSave: (block: Block) => Promise<Result | undefined> | Result | void
  readonly onDelete?: (() => void) | undefined
  readonly onDuplicate?: ((block: Block) => void) | undefined
  readonly onOpenTask?: (() => void) | undefined
  /** Day of the occurrence the member opened; only the duplicate starts from it, Save keeps the series day. */
  readonly occurrenceDay?: number | undefined
  readonly onClose: () => void
  readonly isNew: boolean
  /** Current local clock hour; an agent run cannot be planned before it. */
  readonly nowHour: number
}

/**
 * Create or edit a time block. Running or finished runs open as read-only history with session/stop actions.
 * @param props - target block, sibling blocks for conflict/stale checks, tasks, and save/delete callbacks.
 * @returns the modal dialog element.
 */
export function CalendarBlockDialog({
  block,
  others,
  tasks,
  onSave,
  onDelete,
  onDuplicate,
  onOpenTask,
  occurrenceDay,
  onClose,
  isNew,
  nowHour,
}: CalendarBlockDialogProps) {
  const t = useT()
  const l = useL()
  const nm = useName()
  const personOf = usePersonOf()
  const work = useWork()
  const fmt = useFmtDate()
  const dx = useDo()
  const me = work.actor
  const agents = work.people.filter(p => p.kind === 'agent')
  const [b, setBlock] = useState<Block>(block)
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
  const [deleting, setDeleting] = useState(false)

  const live = others.find(o => o.id === block.id)
  const changed = !isNew && live !== undefined
    && (live.day !== block.day || live.from !== block.from || live.to !== block.to || live.who !== block.who)
    ? live
    : undefined
  const blockRunState = b.kind === 'run' ? effectiveBlockRunState(b, work.runs) : undefined
  const history = b.kind === 'run' && (blockRunState === 'running' || blockRunState === 'done' || blockRunState === 'stopped')
  const kindL = { focus: t('cal.focus2'), run: t('cal.agentRun'), meeting: t('cal.event') }
  const slots = [...new Set([...Array.from({ length: 49 }, (_, i) => i / 2), b.from, b.to])].sort((x, y) => x - y)
  const day = (n: number): string => fmt(n, { weekday: 'short', month: 'short', day: 'numeric' })
  const agent = b.kind === 'run' ? personOf(b.who) : undefined
  const linked = b.task === undefined ? undefined : tasks.find(x => x.id === b.task)
  const effTitle = title.trim() !== ''
    ? title.trim()
    : b.sessionTitle ?? (agent === undefined ? '' : `${nm(agent)}: ${linked?.title[0] ?? t('cal.run2')}`)

  const errs: string[] = []
  if (effTitle === '') errs.push(t('cal.addATitle'))
  if (b.to <= b.from) errs.push(t('cal.theEndMustBeAfter'))
  if (b.kind === 'run' && agent?.kind !== 'agent') errs.push(t('cal.chooseTheAgentThatRuns'))
  const timeChanged = isNew || b.day !== block.day || b.from !== block.from
  if (b.kind === 'run' && !history && timeChanged && (b.day < 0 || (b.day === 0 && b.from < nowHour))) errs.push(t('cal.chooseALaterTime'))
  if (effTitle.length > 120) errs.push(t('cal.titlesAreLimitedToCharacters'))

  const clash = findOwnerConflicts(b, others, b.day, work.today)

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
    <span style={{ width: 96 }}>
      <SelectMenu<string>
        value={String(value)}
        size="sm"
        matchWidth={false}
        numberKeys={false}
        ariaLabel={label}
        options={slots.map(h => ({ id: String(h), label: fmtHour(h) }))}
        onChange={(h) => { set(Number(h)) }}
      />
    </span>
  )

  const openTasks = tasks.filter(x => x.status !== 'done' && x.status !== 'canceled')
  const dirty = title !== initialTitle || JSON.stringify(b) !== JSON.stringify(block)
  const matchedRun = b.run === undefined ? undefined : work.runs.find(r => r.id === b.run)
  const blockSessionId = b.session ?? matchedRun?.session ?? linked?.sessionId
  const linkedSessionTitle = b.sessionTitle ?? matchedRun?.sessionTitle

  const openBlockSession = (overrides?: {
    readonly blockId?: string | undefined
    readonly runId?: string | undefined
    readonly sessionId?: string | undefined
  }): void => {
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
          const saved = await Promise.resolve(onSave({ ...b, title: [effTitle, effTitle], state: 'planned' }))
          if (saved !== undefined && !saved.ok) {
            setSaveErr(storeResultError(saved, t))
            return
          }
          if (saved !== undefined && typeof saved.value === 'string') blockId = saved.value
        }
        const started = await dx.act(() => actions.startRun({
          ...(blockId === undefined ? {} : { block: blockId }),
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
        const val = started.value
        const runId = val !== null && typeof val === 'object' && 'id' in val && typeof (val as { id?: unknown }).id === 'string'
          ? (val as { id: string }).id
          : undefined
        const sessionId = val !== null && typeof val === 'object' && 'session' in val && typeof (val as { session?: unknown }).session === 'string'
          ? (val as { session: string }).session
          : blockSessionId
        openBlockSession({ blockId, runId, sessionId })
        onClose()
      } finally {
        setSaving(false)
      }
    })()
  }

  const secondary: kit.MenuEntry[] = []
  if (onOpenTask !== undefined) secondary.push({ id: 'open', icon: ExternalLink, label: t('cal.openTask'), onSelect: () => { onOpenTask(); onClose() } })
  if (b.kind === 'run' && !history && work.openTaskSession !== undefined) {
    secondary.push(blockSessionId !== undefined
      ? { id: 'session', icon: ExternalLink, label: linkedSessionTitle !== undefined ? `${t('cal.openSession')} · ${linkedSessionTitle}` : t('cal.openLinkedSession'), onSelect: () => { openBlockSession(); onClose() } }
      : { id: 'run-now', icon: Play, label: t('cal.runNowAndOpenSession'), disabled: saving, onSelect: runNowAndOpen })
  }
  if (onDuplicate !== undefined && !isNew && !history) secondary.push({ id: 'duplicate', icon: Copy, label: t('cal.duplicateToNextDay'), onSelect: () => { onDuplicate({ ...b, day: (occurrenceDay ?? block.day) + (b.day - block.day) }); onClose() } })
  if (onDelete !== undefined && !history) secondary.push({ id: 'delete', danger: true, icon: Trash2, label: b.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries'), onSelect: () => { setDeleting(true) } })

  if (deleting && onDelete !== undefined) {
    return (
      <ConfirmDialog
        title={block.repeat === undefined ? t('cal.deleteBlockTitle') : t('cal.deleteSeriesTitle')}
        confirmLabel={block.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries')}
        cancelLabel={t('cal.cancel')}
        closeLabel={t('cal.close')}
        onClose={() => { setDeleting(false) }}
        onConfirm={() => { onDelete(); onClose() }}
      >
        {t(block.repeat === undefined ? 'cal.deleteBlockBody' : 'cal.deleteSeriesBody', { p1: displayBlockTitle(block) })}
      </ConfirmDialog>
    )
  }

  return (
    <SettingsDialog
      title={isNew ? t('cal.newTimeBlock3') : history ? t('cal.agentRun') : t('cal.editTimeBlock')}
      closeLabel={t('cal.close')}
      onClose={onClose}
      size="md"
      dirty={dirty && !history}
      discard={discardLabels(t)}
      footer={(
        <>
          {secondary.length > 0 && (
            <span className={sharedCss['pj-footmenu']}>
              <kit.Menu
                align="start"
                label={t('cal.blockActions')}
                items={secondary}
                trigger={({ ref, onClick }) => <IconButton ref={ref} icon={Ellipsis} label={t('cal.blockActions')} onClick={onClick} />}
              />
            </span>
          )}
          <span className={sharedCss['grow']} />
          {b.kind === 'run' && history && blockSessionId !== undefined && work.openTaskSession !== undefined && (
            <Button variant="primary" icon={<ExternalLink size={16} />} onClick={() => { openBlockSession(); onClose() }}>
              {linkedSessionTitle !== undefined ? `${t('cal.openSession')} · ${linkedSessionTitle}` : t('cal.openSession')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>{history ? t('cal.close') : t('cal.cancel')}</Button>
          {!history && <Button variant="primary" disabled={saving} onClick={save}>{changed !== undefined ? t('cal.saveAnyway') : t('cal.save')}</Button>}
        </>
      )}
    >
      <>
        {saveErr !== null && <div className={sharedCss['banner']} data-v="danger" role="alert"><TriangleAlert size={16} />{saveErr}</div>}
        {changed !== undefined && (
          <div className={sharedCss['banner']} data-v="warning" role="alert">
            <TriangleAlert size={16} />
            {t('cal.changedThisBlockWhileYou', { p1: nm(personOf(changed.by)) || t('cal.someone'), p2: day(changed.day), p3: fmtHour(changed.from), p4: fmtHour(changed.to) })}
          </div>
        )}
        {history && (
          <div className={sharedCss['banner']} data-v="info" role="status">
            <Play size={16} />
            {blockRunState === 'running'
              ? t('cal.isRunningNowThisBlock', { p1: nm(agent) })
              : blockRunState === 'stopped'
                ? t('cal.thisRecordsAStoppedRun')
                : t('cal.thisRecordsAFinishedRun')}
            <span className={sharedCss['grow']} />
            {blockRunState === 'running' && b.run !== undefined && (
              <Button size="xs" variant="ghost" icon={<Square size={14} />} onClick={() => { void dx.act(() => actions.stopRun({ id: b.run }), { ok: t('runStoppedToast'), onOk: onClose }) }}>{t('cal.stopRun')}</Button>
            )}
            {work.openTaskSession !== undefined && (
              <Button size="xs" variant="ghost" icon={<ExternalLink size={14} />} onClick={() => { openBlockSession(); onClose() }}>{t('cal.openLinkedSession')}</Button>
            )}
          </div>
        )}
        <SettingRow label={t('cal.title')} control={<QuietField autoFocus value={title} disabled={history} onChange={setTitle} label={t('cal.title')} invalid={showErr && effTitle === ''} maxLength={140} width={280} placeholder={agent === undefined ? t('cal.blockTitle') : effTitle} />} />
        <SettingRow label={t('cal.type')} control={<Segmented aria-label={t('cal.type')} value={b.kind} onChange={(k) => { if (!history) setB({ kind: k, who: k === 'run' ? (agents.find(a => a.id === b.who)?.id ?? agents[0]?.id ?? null) : me, state: k === 'run' ? 'planned' : undefined }) }} items={KINDS.map(k => ({ id: k, label: kindL[k] }))} />} />
        {b.kind === 'run' && (
          <SettingRow label={t('cal.agent')} control={(
            <kit.PersonPicker
              presence
              people={agents.map(a => ({ id: a.id, name: nm(a), kind: a.kind, ...(a.avatar === undefined ? {} : { avatar: a.avatar }) }))}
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
        <SettingRow label={t('cal.task')} control={(
          <Picker<string>
            value={[b.task ?? 'none']}
            onChange={(v) => { const next = v[0]; setB({ ...(next === undefined || next === 'none' ? { task: undefined } : { task: next }) }) }}
            searchable
            ariaLabel={t('cal.linkedTask')}
            width={320}
            searchPlaceholder={t('cal.searchTasks')}
            options={[{ id: 'none', label: t('cal.noLinkedTask') }, ...openTasks.slice(0, 40).map(x => ({ id: x.id, label: l(x.title), sub: x.id, art: <StatusIcon status={x.status} size={14} /> }))]}
            trigger={({ ref, onClick, open: isOpen }) => (
              <Button ref={ref} variant="ghost" size="sm" disabled={history} aria-expanded={isOpen} onClick={onClick} style={{ maxWidth: 260 }}>
                {linked === undefined ? t('cal.noLinkedTask') : <><StatusIcon status={linked.status} size={14} /><span className={sharedCss['trunc']}>{l(linked.title)}</span></>}
              </Button>
            )}
          />
        )} />
        {b.kind === 'run' && linkedSessionTitle !== undefined && (
          <SettingRow label={t('cal.openLinkedSession')} control={(
            work.openTaskSession !== undefined
              ? <Button variant="ghost" size="sm" icon={<ExternalLink size={16} />} onClick={() => { openBlockSession(); onClose() }} style={{ maxWidth: 260 }}><span className={sharedCss['trunc']}>{linkedSessionTitle}</span></Button>
              : <span className={cx(sharedCss['t-ui-reg'], sharedCss['c1'], sharedCss['trunc'])} style={{ maxWidth: 260 }}>{linkedSessionTitle}</span>
          )} />
        )}
        <SettingRow label={t('cal.date')} control={(
          <div className={cx(sharedCss['row'], sharedCss['gap1'])}>
            <IconButton icon={ChevronLeft} size="xs" disabled={history} label={t('cal.previousDay')} onClick={() => { setB({ day: b.day - 1 }) }} />
            <span className={cx(sharedCss['t-ui-reg'], sharedCss['c1'], sharedCss['tnum'])} style={{ minWidth: 110, textAlign: 'center' }}>{day(b.day)}</span>
            <IconButton icon={ChevronRight} size="xs" disabled={history} label={t('cal.nextDay')} onClick={() => { setB({ day: b.day + 1 }) }} />
          </div>
        )} />
        <SettingRow label={t('cal.time')} control={<div className={cx(sharedCss['row'], sharedCss['gap2'])}>{hourMenu(b.from, (n) => { setB({ from: n, to: Math.max(b.to, n + 0.5) }) }, t('cal.start'))}<span className={sharedCss['c3']}>–</span>{hourMenu(b.to, (n) => { setB({ to: n }) }, t('cal.end'))}</div>} />
        <SettingRow label={t('cal.repeat')} {...(b.repeat === undefined ? {} : { desc: t('cal.changesApplyToTheWhole') })} control={(
          <SelectMenu<string> quiet value={b.repeat ?? 'never'} ariaLabel={t('cal.repeat')} onChange={(k) => { if (!history) setB({ repeat: k === 'weekly' || k === 'weekdays' ? k : undefined }) }}
            options={[{ id: 'never', label: t('cal.never') }, { id: 'weekly', label: t('cal.weekly') }, { id: 'weekdays', label: t('cal.weekdays') }]} />
        )} />
        {!isNew && block.by !== undefined && block.by !== me && <p className={cx(sharedCss['t-caption'], sharedCss['c3'], sharedCss['row'], sharedCss['gap1'])} style={{ margin: 0 }}>{t('cal.addedBy2')} {nm(personOf(block.by))}</p>}
        {showErr && errs.map(e => <p key={e} className={cx(sharedCss['t-caption'], sharedCss['pj-perr'])} style={{ margin: 0 }} role="alert"><TriangleAlert size={12} />{e}</p>)}
        {errs.length === 0 && clash[0] !== undefined && <div className={sharedCss['banner']} data-v="warning"><TriangleAlert size={16} />{t('cal.overlapsYouCanStillSave', { p1: displayBlockTitle(clash[0]) })}</div>}
      </>
    </SettingsDialog>
  )
}
