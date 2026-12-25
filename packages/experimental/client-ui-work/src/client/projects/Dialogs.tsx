/** Dialogs of the page: saved views, milestones, trash, cancel, merge, and project settings. */

import { useEffect, useState } from 'react'
import { Archive, Diamond, Plus, RotateCcw, TriangleAlert } from 'lucide-react'
import { ConfirmDialog, Dialog, EmptyState, QuietArea, QuietField, SettingsDialog, kit, Button, isComposingKey, useUnmountSave } from '@moonweaveai/orsus-client-ui-primitives'
import { discardLabels } from './Flows.tsx'
import { projectIcon, StatusIcon } from './parts.tsx'
import { actions, storeResultError, useDo, useName, useT, useWork, type Id, type Project, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

const DAY_MS = 86_400_000

const Err = ({ text }: { text: string }) => <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{text}</p>

/** ISO date of a day given as an offset from today. */
export const isoOf = (today: number, offset: number): string => new Date((today + offset) * DAY_MS).toISOString().slice(0, 10)
/** Offset from today of an ISO date. */
export const offsetOf = (today: number, iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS) - today

/**
 * Single-line field that commits on blur or Enter; Escape restores the stored value.
 * @param props.value - stored text.
 * @param props.label - accessible name.
 * @param props.onCommit - receives the edited text when it differs.
 * @returns the field.
 */
export function CommitField({ value, label, onCommit }: { value: string; label: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value)
  const [seen, setSeen] = useState(value)
  const owed = useUnmountSave()
  // A value stored elsewhere replaces the typed text, so no save of that text is owed.
  if (seen !== value) { setSeen(value); setV(value); owed.drop() }
  const type = (next: string) => {
    setV(next)
    if (next === value) owed.drop()
    else owed.hold(() => { onCommit(next) })
  }
  return (
    <span style={{ flex: 1, minWidth: 0, display: 'flex' }}
      onKeyDown={(e) => {
        if (isComposingKey(e)) return
        if (e.key === 'Enter') (e.target as HTMLElement).blur()
        if (e.key === 'Escape' && v !== value) { e.stopPropagation(); type(value) }
      }}>
      <QuietField value={v} onChange={type} label={label} size="sm" onBlur={() => { owed.drop(); if (v !== value) onCommit(v) }} />
    </span>
  )
}

/**
 * The platform's date input, sized for a settings row.
 * @param props - offset from today, accessible label, change handler, and optional disabled flag.
 * @returns the input. Clearing it keeps the previous date.
 */
export function DateField(props: { days: number; label: string; onChange: (days: number) => void; disabled?: boolean }) {
  const { days, label, onChange, disabled } = props
  const { today } = useWork()
  return (
    <input type="date" className={css['pj-datein']} value={isoOf(today, days)} aria-label={label} disabled={disabled === true}
      onChange={(event) => { if (event.target.value !== '') onChange(offsetOf(today, event.target.value)) }} />
  )
}

/**
 * Save the current view layout, grouping, filters and search under a name.
 * @param props.draft - the layout to save.
 * @param props.onSaved - receives the new view id.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function SaveViewDialog({ draft, onClose, onSaved }: {
  draft: { view: string; by: string; filters: Record<string, string[]>; q: string }
  onClose: () => void
  onSaved: (id: string) => void
}) {
  const t = useT(); const d = useDo(); const { views } = useWork()
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const submit = () => {
    const n = name.trim()
    if (views.some(v => v.name[0].toLowerCase() === n.toLowerCase())) { setErr(t('aViewWithThisName')); return }
    setErr('')
    void d.act(() => actions.createView({ name: n, layout: draft.view, group: draft.by, filters: draft.filters, q: draft.q }), {
      ok: t('savedView', { n }),
      onOk: (r) => {
        if (typeof r.value === 'string') onSaved(r.value)
        onClose()
      },
    }).then((res) => {
      if (!res.ok) setErr(storeResultError(res, t))
    })
  }
  return (
    <Dialog title={t('saveView')} description={t('savesTheCurrentLayoutGrouping')} width={440} closeLabel={t('close')} onClose={onClose}
      dirty={name.trim() !== ''} discard={discardLabels(t)} onSubmit={() => { if (name.trim() !== '') submit() }}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" disabled={name.trim() === ''} onClick={submit}>{t('save')}</Button></>}>
      <QuietField autoFocus value={name} onChange={(v) => { setName(v); setErr('') }} label={t('viewName')} invalid={err !== ''} placeholder={t('viewNameForExampleThis')} maxLength={60} />
      {err !== '' && <Err text={err} />}
    </Dialog>
  )
}

/**
 * Rename, duplicate and delete saved views.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function ManageViewsDialog({ onClose }: { onClose: () => void }) {
  const t = useT(); const d = useDo(); const { views } = useWork()
  const [err, setErr] = useState<Record<string, string>>({})
  return (
    <Dialog title={t('manageViews')} width={560} closeLabel={t('close')} onClose={onClose} footer={<><span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
      {views.length === 0 && <EmptyState compact illustration="tasks" title={t('views.emptyTitle')} body={t('views.emptyDesc')} />}
      {views.map(v => (
        <div key={v.id} className={cx(css['col'], css['gap1'])}>
          <div className={css['pj-agrow']}>
            <CommitField value={v.name[0]} label={t('viewName')} onCommit={(nv) => {
              const n = nv.trim()
              if (n === v.name[0]) return
              if (n === '' || views.some(o => o.id !== v.id && o.name[0].toLowerCase() === n.toLowerCase())) { setErr(x => ({ ...x, [v.id]: n === '' ? t('nameIsEmpty') : t('aViewWithThisName') })); return }
              setErr(x => ({ ...x, [v.id]: '' }))
              void d.act(() => actions.renameView({ id: v.id, name: n }))
            }} />
            <kit.IconButton icon={G.copy} size="xs" label={t('duplicateView')} onClick={() => { void d.act(() => actions.createView({ name: `${v.name[0]} (copy)`, ...(v.layout === undefined ? {} : { layout: v.layout }), ...(v.group === undefined ? {} : { group: v.group }), filters: v.filters ?? {}, q: v.q ?? '' })) }} />
            <kit.IconButton icon={G.trash} size="xs" label={t('deleteView')} onClick={() => { void d.act(() => actions.deleteView({ id: v.id }), { ok: t('deletedView', { name: v.name[0] }) }) }} />
          </div>
          {err[v.id] !== undefined && err[v.id] !== '' && <Err text={err[v.id] as string} />}
        </div>
      ))}
    </Dialog>
  )
}

/**
 * Milestones of one project: create, rename, move, and delete with the number of tasks that use each.
 * @param props.project - project shown first.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function MilestonesDialog({ project: initial, onClose }: { project: Id; onClose: () => void }) {
  const t = useT(); const d = useDo(); const work = useWork()
  const projects = work.projects.filter(p => p.status === 'active')
  const [chosen, setChosen] = useState(initial)
  // The dialog can open before the projects have loaded.
  const pid = work.projects.some(p => p.id === chosen) ? chosen : projects[0]?.id ?? ''
  const [name, setName] = useState('')
  const [at, setAt] = useState(14)
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const list = work.milestones.filter(m => m.project === pid).sort((a, b) => a.at - b.at)
  const add = () => {
    if (adding) return
    if (name.trim() === '') { setErr(t('aMilestoneNeedsAName')); return }
    setAdding(true)
    void d.act(() => actions.createMilestone({ project: pid, title: name.trim(), at }), { ok: t('createdMilestone', { p1: name.trim() }), onOk: () => { setName(''); setErr('') } })
      .finally(() => { setAdding(false) })
  }
  return (
    <Dialog title={t('milestones')} description={t('milestonesShowOnTheTimeline')} width={560} closeLabel={t('close')} onClose={onClose} footer={<><span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
      <div className={cx(css['row'], css['pj-wrap'], css['gap2'])} role="group" aria-label={t('project')}>
        {projects.map(p => (
          <kit.Chip key={p.id} on={pid === p.id} icon={projectIcon(p.id)} onClick={() => { setChosen(p.id); setErr('') }}>{p.name[0]}</kit.Chip>
        ))}
      </div>
      <div className={css['pj-lbnew']}>
        <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) add() }}>
          <QuietField value={name} onChange={(v) => { setName(v); setErr('') }} label={t('newMilestoneName')} invalid={err !== ''} placeholder={t('newMilestoneNameEnterTo')} size="sm" />
        </span>
        <DateField days={at} label={t('date')} onChange={setAt} />
        <Button variant="secondary" size="sm" icon={<Plus size={16} />} loading={adding} onClick={add}>{t('add')}</Button>
      </div>
      {err !== '' && <Err text={err} />}
      {list.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])}>{t('thisProjectHasNoMilestones')}</p>}
      {list.map((m) => {
        const n = work.tasks.filter(x => x.milestone === m.id).length
        return (
          <div key={m.id} className={css['pj-agrow']}>
            <Diamond size={14} />
            <CommitField value={m.title[0]} label={t('milestoneName')} onCommit={(nv) => { const v = nv.trim(); if (v !== '') void d.act(() => actions.updateMilestone({ id: m.id, patch: { title: v } })) }} />
            <DateField days={m.at} label={t('date')} onChange={(v) => { void d.act(() => actions.updateMilestone({ id: m.id, patch: { at: v } })) }} />
            <span className={cx(css['t-caption'], css['c3'], css['tnum'])} style={{ minWidth: 70 }}>{t(n === 1 ? 'tasks.one' : 'tasks', { n })}</span>
            <kit.IconButton icon={G.trash} size="xs" label={t('deleteMilestone')} onClick={() => { void d.act(() => actions.deleteMilestone({ id: m.id }), { ok: t('deletedTasksNoLongerBelong', { p1: m.title[0], n }) }) }} />
          </div>
        )
      })}
    </Dialog>
  )
}

/**
 * Deleted tasks: restore or delete forever.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function TrashDialog({ onClose }: { onClose: () => void }) {
  const t = useT(); const d = useDo(); const work = useWork()
  const trash = work.tasks.filter(x => x.trashed === true)
  const [sure, setSure] = useState(false)
  return (
    <>
      <Dialog title={t('trash')} description={t('deletedTasksStayInThe')} width={560} closeLabel={t('close')} onClose={onClose}
        footer={<>{trash.length > 0 && <Button variant="danger-text" onClick={() => { setSure(true) }}>{t('emptyTrash')}</Button>}<span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('done')}</Button></>}>
        {trash.length === 0 && <div role="status"><EmptyState compact illustration="trash" title={t('theTrashIsEmpty')} body={t('trash.emptyDesc')} /></div>}
        {trash.map(x => (
          <div key={x.id} className={css['pj-agrow']}>
            <StatusIcon status={x.status} size={14} /><span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span><span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>{x.title[0]}</span>
            <Button size="xs" variant="ghost" icon={<RotateCcw size={14} />} onClick={() => { void d.act(() => actions.restoreTask({ id: x.id }), { ok: t('restored', { id: x.id }) }) }}>{t('restore')}</Button>
          </div>
        ))}
      </Dialog>
      {sure && (
        <ConfirmDialog title={t('deleteP1TasksForever', { p1: trash.length })} confirmLabel={t('deleteForever')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setSure(false) }}
          onConfirm={() => { for (const x of trash) void d.act(() => actions.purgeTask({ id: x.id })); setSure(false) }}>{t('deletingForeverCannotBeUndone')}</ConfirmDialog>
      )}
    </>
  )
}

/**
 * Cancel tasks with an optional reason. A task that a run or block still holds answers "in use", which the page offers to stop.
 * @param props.tasks - tasks to cancel.
 * @param props.onClose - closes the dialog.
 * @param props.onDone - called after the request was sent.
 * @returns the dialog.
 */
export function CancelTaskDialog({ tasks, onClose, onDone }: { tasks: Task[]; onClose: () => void; onDone?: () => void }) {
  const t = useT(); const d = useDo()
  const [why, setWhy] = useState('')
  const go = () => {
    const reason = why.trim()
    const finish = () => { onClose(); onDone?.() }
    void Promise.all(tasks.map(x => d.act(
      () => actions.cancelTask({ id: x.id, ...(reason === '' ? {} : { reason }) }),
      { ok: t('canceledP1Tasks.one', { p1: 1 }), onForced: finish },
    ))).then((results) => {
      if (results.every(r => r.ok)) finish()
    })
  }
  const first = tasks[0]
  return (
    <>
      <ConfirmDialog title={tasks.length === 1 && first !== undefined ? t('cancel2', { id: first.id }) : t('cancelTasks', { length: tasks.length })} cancelLabel={t('back')} confirmLabel={t('cancelTask')}
        closeLabel={t('close')} onClose={onClose} onConfirm={go}>
        <div className={css['col']} style={{ gap: 12 }}>
          <p className={cx(css['t-ui-reg'], css['c2'])} style={{ margin: 0 }}>{t('canceledTasksStayInThe', { names: tasks.length === 1 && first !== undefined ? `“${first.title[0]}”` : tasks.map(x => x.id).join(', ') })}</p>
          <QuietArea value={why} onChange={setWhy} label={t('reason')} placeholder={t('reasonOptionalTheAssigneeAnd')} rows={2} />
        </div>
      </ConfirmDialog>
      {d.node}
    </>
  )
}

/**
 * Merge two tasks that describe the same work: one is kept, the other goes to the trash.
 * @param props.ids - the two task ids.
 * @param props.tasks - all tasks.
 * @param props.onClose - closes the dialog.
 * @param props.onDone - called after a successful merge.
 * @returns the dialog.
 */
export function MergeTasksDialog({ ids, tasks, onClose, onDone }:
{ ids: [string, string]; tasks: readonly Task[]; onClose: () => void; onDone: () => void }) {
  const t = useT(); const d = useDo()
  const [into, setInto] = useState(ids[0])
  const from = ids[0] === into ? ids[1] : ids[0]
  const pair = [tasks.find(x => x.id === into), tasks.find(x => x.id === from)]
  const merge = () => {
    void d.act(() => actions.mergeTasks({ from, into }), { ok: t('mergedInto', { from, into }), onOk: () => { onDone(); onClose() } })
  }
  return (
    <>
      <Dialog title={t('mergeTasks')} description={t('keepOneTaskTheOther')} width={560} closeLabel={t('close')} onClose={onClose}
        footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" icon={<Archive size={16} />} onClick={merge}>{t('merge')}</Button></>}>
        <div className={cx(css['col'], css['gap2'])} role="radiogroup" aria-label={t('keepWhich')}>
          {pair.map(x => x !== undefined && (
            <button key={x.id} type="button" role="radio" aria-checked={x.id === into} className={css['pj-pick']} data-on={x.id === into || undefined} onClick={() => { setInto(x.id) }}>
              <StatusIcon status={x.status} size={14} /><span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span>
              <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>{x.title[0]}</span>
              <span className={cx(css['t-caption'], css['c3'])}>{x.id === into ? t('keep') : t('goesToTrash')}</span>
            </button>
          ))}
        </div>
        <p className={cx(css['t-caption'], css['c3'])} style={{ margin: 0 }}>{t('labelsSubTasksCommentsAnd', { from, into })}</p>
      </Dialog>
      {d.node}
    </>
  )
}

/**
 * Project settings: name, description, lead, members, health and due date; archive and delete with a destination for its tasks.
 * @param props.project - the project.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function ProjectDialog({ project: p, onClose }: { project: Project; onClose: () => void }) {
  const t = useT(); const d = useDo(); const work = useWork(); const personName = useName()
  const tasks = work.tasks.filter(x => x.project === p.id && x.trashed !== true)
  const others = work.projects.filter(x => x.status === 'active' && x.id !== p.id)
  const ms = work.milestones.filter(m => m.project === p.id)
  const [name, setName] = useState(p.name[0])
  const [err, setErr] = useState('')
  const [del, setDel] = useState(false)
  const [dest, setDest] = useState<string>('trash')
  const [health, setHealth] = useState(p.health)
  const [due, setDue] = useState(p.due)
  const [lead, setLead] = useState<string>(p.lead ?? '')
  const [members, setMembers] = useState<string[]>(p.members)
  const [descr, setDescr] = useState(p.description ?? '')
  const [goalId, setGoalId] = useState<string>(p.goalId ?? '')
  const goals = work.goals.filter(goal => goal.archived !== true || goal.id === p.goalId)
  const n = tasks.length
  const archived = p.status === 'archived'
  const pickerPeople = work.people.map(x => ({
    id: x.id,
    name: personName(x),
    kind: x.kind,
    ...(x.avatar === undefined ? {} : { avatar: x.avatar }),
  }))
  const [busy, setBusy] = useState(false)
  const save = () => {
    const patch = {
      ...(health !== p.health ? { health } : {}), ...(due !== p.due ? { due } : {}), ...(lead !== (p.lead ?? '') ? { lead: lead === '' ? null : lead } : {}),
      ...(JSON.stringify(members) !== JSON.stringify(p.members) ? { members } : {}), ...(descr.trim() !== (p.description ?? '') ? { description: descr.trim() } : {}),
      ...(goalId !== (p.goalId ?? '') ? { goalId: goalId === '' ? null : goalId } : {}),
    }
    const finish = async (): Promise<void> => {
      if (Object.keys(patch).length > 0) {
        const updated = await d.act(() => actions.updateProject({ id: p.id, patch }), { ok: t('projectUpdated') })
        if (!updated.ok) { setErr(storeResultError(updated, t)); return }
      }
      onClose()
    }
    if (name.trim() === p.name[0] && Object.keys(patch).length === 0) {
      onClose()
      return
    }
    setErr('')
    setBusy(true)
    void (async () => {
      try {
        if (name.trim() === p.name[0]) { await finish(); return }
        const renamed = await d.act(() => actions.renameProject({ id: p.id, name: name.trim() }), { ok: Object.keys(patch).length === 0 ? t('projectUpdated') : undefined })
        if (renamed.ok) await finish()
        else setErr(renamed.status === 'invalid' ? t('aProjectWithThisNameExists') : storeResultError(renamed, t))
      } finally {
        setBusy(false)
      }
    })()
  }
  const remove = () => {
    const runDelete = () => {
      void d.act(() => actions.deleteProject({ id: p.id }), { ok: t('deletedProject', { p1: p.name[0] }), onOk: onClose }).then((res) => {
        if (!res.ok && res.status !== 'in-use') {
          setDel(false)
          setErr(storeResultError(res, t))
        }
      })
    }
    if (dest === 'trash') { runDelete(); return }
    void Promise.all(tasks.map(x => d.act(() => actions.moveTask({ id: x.id, project: dest })))).then((results) => {
      const failed = results.find((r): r is Exclude<typeof r, { ok: true }> => !r.ok)
      if (failed !== undefined) {
        setDel(false)
        setErr(storeResultError(failed, t))
        return
      }
      runDelete()
    })
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Enter' && !isComposingKey(e) && (e.metaKey || e.ctrlKey) && !del) { e.preventDefault(); save() } }
    window.addEventListener('keydown', k)
    return () => { window.removeEventListener('keydown', k) }
  })
  const dirty = name !== p.name[0] || health !== p.health || due !== p.due || lead !== (p.lead ?? '') || JSON.stringify(members) !== JSON.stringify(p.members) || descr.trim() !== (p.description ?? '') || goalId !== (p.goalId ?? '')
  return (
    <>
      <SettingsDialog title={name} onTitle={(v) => { setName(v); setErr('') }} titleFocus nameLabel={t('projectName')} description={t('tasksMilestones', { n, length: ms.length })} onClose={onClose} closeLabel={t('close')}
        dirty={dirty} discard={discardLabels(t)} size="md"
        footer={<><span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy} onClick={save}>{t('save')}</Button></>}
        danger={[
          { title: archived ? t('unarchive') : t('archiveProject'), desc: archived ? t('theProjectShowsInPickers') : t('itNoLongerShowsIn'), label: archived ? t('unarchive') : t('archive'), reversible: true,
            onClick: () => {
              void d.act(() => (archived ? actions.restoreProject({ id: p.id }) : actions.archiveProject({ id: p.id })), { ok: archived ? t('unarchived') : t('archivedItNoLongerShows') }).then((res) => {
                if (res.ok) onClose()
                else setErr(storeResultError(res, t))
              })
            } },
          { title: t('deleteProject'), desc: t('tasksGoToTheTrash'), label: t('delete2'), onClick: () => { setDel(true) } },
        ]}>
        {err !== '' && <Err text={err} />}
        <kit.SettingRow layout="stacked" label={t('description')} desc={t('whatTheProjectAchievesAnd')} control={<QuietArea value={descr} onChange={setDescr} rows={2} label={t('description')} placeholder={t('addADescription')} />} />
        <kit.SettingRow label={t('lead')} desc={t('whoAnswersForTheProject')} control={<kit.SelectMenu<string> quiet value={lead} ariaLabel={t('lead')} placeholder={t('noLead')} options={[{ id: '', label: t('noLead') }, ...pickerPeople.map(x => ({ id: x.id, label: x.name }))]} onChange={setLead} />} />
        <kit.SettingRow label={t('members')} desc={t('peopleAndAgentsWhoCan')} control={<kit.Picker<string> quiet multiple searchable ariaLabel={t('members')} value={members} onChange={setMembers} options={pickerPeople.map(x => ({ id: x.id, label: x.name }))} summary={selected => t('members2', { length: selected.length })} />} />
        <kit.SettingRow
          label={t('linkedGoal')}
          desc={t('projectProgressRollsUpTo')}
          control={(
            <kit.SelectMenu<string> quiet value={goalId} ariaLabel={t('linkedGoal')} placeholder={t('noGoal')} onChange={setGoalId}
              options={[{ id: '', label: t('noGoal') }, ...goals.map(goal => ({ id: goal.id, label: goal.title }))]} />
          )}
        />
        <kit.SettingRow label={t('health')} control={<kit.Segmented aria-label={t('health')} value={health} onChange={setHealth} items={[{ id: 'on', label: t('onTrack') }, { id: 'risk', label: t('atRisk') }, { id: 'off', label: t('attention') }]} />} />
        <kit.SettingRow label={t('dueDate')} control={<span className={css['pj-contents']}><DateField days={due} label={t('dueDate')} onChange={setDue} /></span>} />
      </SettingsDialog>
      {del && (
        <ConfirmDialog title={t('proj.deleteTitle', { name: p.name[0] })} confirmLabel={t('deleteProject')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setDel(false) }} onConfirm={remove}>
          <div className={css['col']} style={{ gap: 12 }}>
            <p style={{ margin: 0 }}>{t('tasksAndMilestonesMilestonesAre', { n, length: ms.length })}</p>
            <kit.SelectMenu<string> value={dest} ariaLabel={t('whereTasksGo')} onChange={setDest}
              options={[{ id: 'trash', label: t('moveToTrashRestorableFor') }, ...others.map(o => ({ id: o.id, label: t('moveTo', { p1: o.name[0] }) }))]} />
          </div>
        </ConfirmDialog>
      )}
      {d.node}
    </>
  )
}
