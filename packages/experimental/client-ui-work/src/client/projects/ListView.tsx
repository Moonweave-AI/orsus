/** Grouped dense task list: status groups, rows with inline editors, keyboard navigation, selection and bulk actions. */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Bot, ChevronDown, ChevronRight, CopyPlus, ListChecks, Plus, Repeat, ShieldAlert, Tag } from 'lucide-react'
import { kit, Button, isComposingKey, useRowWindow, type RowWindow } from '@moonweaveai/orsus-client-ui-primitives'
import { FieldPop, dueTone, prioLabel, statusLabel, useDueText, type FieldKind } from './cells.tsx'
import { LabelPicker } from './Labels.tsx'
import { Kbd, LabelDot, PrioIcon, projectIcon, STATUSES, StatusIcon, Who } from './parts.tsx'
import { useName, usePersonOf, useT, useWork, type Prio, type Task, type TaskDef } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

export type GroupBy = 'status' | 'assignee' | 'project' | 'priority'

/** Operations the views call on tasks. */
export interface Ops {
  patch(id: string, p: Partial<Task>): void
  patchMany(ids: string[], p: Partial<Task>): void
  remove?: (ids: string[]) => void
  add(title: string, def: TaskDef): void
  open(id: string, run?: boolean): void
  /** Opens the delete confirmation; falls back to `remove`. */
  askDelete?: (ids: string[]) => void
  askCancel?(ids: string[]): void
  merge?(a: string, b: string): void
}
interface Group { key: string; label: string; lead: ReactNode; tasks: Task[]; def: TaskDef }

/** Height of one task row, in pixels. */
const ROW_HEIGHT = 36
/** A list with more tasks than this draws each longer group in parts. */
const DRAW_ALL = 60

/** The rows of one group; a long list draws only those near the window. */
function GroupRows({ tasks, whole, pinned, lead, children }: {
  tasks: readonly Task[]
  /** The whole list is short enough to draw. */
  whole: boolean
  pinned: string | null
  lead: ReactNode
  children: (task: Task, place: ReturnType<RowWindow['row']>) => ReactNode
}) {
  const rows = useRowWindow({ keys: tasks.map(x => x.id), estimate: ROW_HEIGHT, pinned: [pinned], threshold: whole ? tasks.length : 8 })
  return (
    <div role="presentation" ref={rows.ref}>
      {lead}
      {rows.segments.map(segment => segment.index === undefined
        ? <div key={segment.key} aria-hidden="true" style={{ height: segment.space }} />
        : children(tasks[segment.index] as Task, rows.row(segment.index)))}
    </div>
  )
}

/**
 * Split tasks into the groups of one grouping.
 * @param tasks - visible tasks.
 * @param by - grouping.
 * @returns the groups, empty ones included.
 */
export function useGroups(tasks: readonly Task[], by: GroupBy): Group[] {
  const t = useT(); const name = useName(); const work = useWork()
  return useMemo(() => {
    if (by === 'status') return STATUSES.map(s => ({ key: s, label: statusLabel(t, s), lead: <StatusIcon status={s} />, tasks: tasks.filter(x => x.status === s), def: { status: s } }))
    if (by === 'assignee') {
      return [...work.people.map(p => p.id), 'none'].map(id => ({ key: id, label: id === 'none' ? t('unassigned') : name(work.people.find(p => p.id === id)), lead: <Who id={id === 'none' ? null : id} size={18} />, tasks: tasks.filter(x => (x.assignee ?? 'none') === id), def: { assignee: id === 'none' ? null : id } }))
    }
    if (by === 'project') return work.projects.filter(p => p.status === 'active').map(p => ({ key: p.id, label: p.name[0], lead: <kit.I icon={projectIcon(p.id)} size={16} />, tasks: tasks.filter(x => x.project === p.id), def: { project: p.id } }))
    return ([1, 2, 3, 4, 0] as Prio[]).map(p => ({ key: `${p}`, label: prioLabel(t, p), lead: <PrioIcon prio={p} />, tasks: tasks.filter(x => x.prio === p), def: { prio: p } }))
  }, [tasks, by, t, name, work.people, work.projects])
}

function readCollapsed(memo: string, by: GroupBy): Set<string> {
  try {
    const raw = localStorage.getItem(memo)
    if (raw !== null) return new Set<string>(JSON.parse(raw) as string[])
  } catch (error) { void error /* storage unavailable or corrupt: fall back to the default */ }
  return new Set(by === 'status' ? ['canceled'] : [])
}

/**
 * The list view.
 * @param props - visible tasks, grouping, operations, peek and selection state, and the quick-create state.
 * @returns the list, footer and bulk bar.
 */
export function ListView({ tasks, by, ops, peekId, sel, setSel, composing, setComposing, total, onManageLabels }: {
  tasks: readonly Task[]
  by: GroupBy
  ops: Ops
  peekId: string | null
  sel: Set<string>
  setSel: (s: Set<string>) => void
  composing: string | null
  setComposing: (k: string | null) => void
  total: number
  onManageLabels?: () => void
}) {
  const t = useT()
  const groups = useGroups(tasks, by)
  const memo = `pj.collapsed.${by}`
  const [collapsed, setCollapsedRaw] = useState<Set<string>>(() => readCollapsed(memo, by))
  const setCollapsed = (next: Set<string>) => {
    setCollapsedRaw(next)
    try { localStorage.setItem(memo, JSON.stringify([...next])) } catch (error)
    { void error /* storage unavailable: the choice lasts for this page only */ }
  }
  const [focus, setFocus] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const { readOnly } = useWork()
  const flat = useMemo(() => groups.filter(g => !collapsed.has(g.key)).flatMap(g => g.tasks.map(x => x.id)), [groups, collapsed])
  // A screen reader counts a row among all open rows, drawn or not.
  const places = useMemo(() => new Map(flat.map((id, index) => [id, index + 1])), [flat])
  const toggleSel =
    (id: string) => { const next = new Set(sel); if (next.has(id)) next.delete(id); else next.add(id); setSel(next); setAnchor(id) }
  const rowEl = (id: string) => wrap.current?.querySelector<HTMLElement>(`[data-row="${id}"]`)
  const move = (dir: 1 | -1, extend: boolean) => {
    const index = focus === null ? -1 : flat.indexOf(focus)
    const next = flat[Math.max(0, Math.min(flat.length - 1, index + dir))]
    if (next === undefined) return
    setFocus(next)
    if (extend) { const set = new Set(sel); if (focus !== null) set.add(focus); set.add(next); setSel(set) }
    requestAnimationFrame(() => { rowEl(next)?.scrollIntoView({ block: 'nearest' }) })
  }
  const firstKey = groups.find(g => g.tasks.length > 0)?.key ?? groups[0]?.key ?? 'todo'
  const onKey = (e: KeyboardEvent) => {
    if (isComposingKey(e) || (e.target as HTMLElement).closest('input,textarea,[contenteditable]')) return
    const key = e.key.toLowerCase()
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.nativeEvent.getModifierState('AltGraph')
    if ((key === 'j' || key === 'arrowdown') && plain) { e.preventDefault(); move(1, e.shiftKey) }
    else if ((key === 'k' || key === 'arrowup') && plain) { e.preventDefault(); move(-1, e.shiftKey) }
    else if (key === 'x' && plain && focus !== null && !readOnly) { e.preventDefault(); toggleSel(focus) }
    else if ((key === 'enter' || key === ' ') && plain && focus !== null && (e.target as HTMLElement).closest('[data-cell]') === null) { e.preventDefault(); ops.open(focus) }
    else if (key === 'escape' && plain) { if (sel.size > 0) { e.stopPropagation(); setSel(new Set()) } }
    else if (key === 'a' && mod && !readOnly) { e.preventDefault(); setSel(new Set(flat)) }
    else if (key === 'c' && plain && !readOnly) { e.preventDefault(); setComposing(firstKey) }
    else if (!readOnly && focus !== null && sel.size === 0 && ['s', 'p', 'a', 'd', 'l'].includes(key) && plain) {
      e.preventDefault()
      const cell = { s: 'status', p: 'prio', a: 'assignee', d: 'due', l: 'label' }[key]
      rowEl(focus)?.querySelector<HTMLElement>(`[data-cell="${cell}"]`)?.click()
    }
  }
  useEffect(() => { if (focus !== null && !flat.includes(focus)) setFocus(null) }, [flat, focus])
  const bulk = sel.size > 0
  const selected = tasks.filter(x => sel.has(x.id))
  const common = selected[0] === undefined ? [] : selected[0].labels.filter(label => selected.every(x => x.labels.includes(label)))
  const bulkLabel: Record<string, string> = { status: t('status'), assignee: t('assignee'), prio: t('priority'), due: t('due') }
  return (
    <>
      <div ref={wrap} className={css['pj-list']} role="listbox" aria-multiselectable="true" data-inline-list aria-label={t('taskList')} tabIndex={0} onKeyDown={onKey}
        onFocus={(e) => { const first = flat[0]; if (e.target === wrap.current && focus === null && first !== undefined) setFocus(first) }}>
        {groups.map((g) => {
          if (g.tasks.length === 0 && composing !== g.key) return null
          const closed = collapsed.has(g.key)
          return (
            <section key={g.key} className={css['pj-group']}>
              <div className={css['pj-ghead']}>
                <button type="button" className={css['pj-gtoggle']} aria-expanded={!closed} onClick={() => { const next = new Set(collapsed); if (closed) next.delete(g.key); else next.add(g.key); setCollapsed(next) }}>
                  <span className={css['pj-chev']} data-open={!closed}><ChevronRight size={12} /></span>{g.lead}<span className={cx(css['t-ui'], css['c1'])}>{g.label}</span><span className={cx(css['t-ui-reg'], css['c3'], css['tnum'])}>{g.tasks.length}</span>
                </button>
                <span className={css['grow']} />
                {!readOnly && <kit.IconButton icon={G.plus} size="xs" label={t('newTaskInGroup')} onClick={() => { setComposing(g.key); if (closed) { const next = new Set(collapsed); next.delete(g.key); setCollapsed(next) } }} />}
              </div>
              {!closed && (
                <GroupRows tasks={g.tasks} whole={flat.length <= DRAW_ALL} pinned={focus}
                  lead={composing === g.key && <NewRow lead={g.lead} onAdd={(title) => { ops.add(title, g.def) }}
                    onClose={() => { setComposing(null) }} />}>
                  {(x, place) => (
                    <Row key={x.id} task={x} ops={ops} selected={sel.has(x.id)} focused={focus === x.id} peeked={peekId === x.id}
                      anySel={bulk}
                      place={flat.length <= DRAW_ALL ? place : { ...place, 'aria-setsize': flat.length, 'aria-posinset': places.get(x.id) }}
                      onToggle={(shift) => {
                        if (shift && anchor !== null)
                        { const a = flat.indexOf(anchor); const b = flat.indexOf(x.id); const [lo, hi] = a < b ? [a, b] : [b, a]
                          setSel(new Set([...sel, ...flat.slice(lo, hi + 1)])) } else toggleSel(x.id)
                      }}
                      onFocus={() => { setFocus(x.id) }} />
                  )}
                </GroupRows>
              )}
            </section>
          )
        })}
        {tasks.length > 0 && composing === null && (
          <button type="button" className={css['pj-addrow']} disabled={readOnly} onClick={() => { setComposing(firstKey) }}><Plus size={14} />{t('newTask')}<Kbd k="C" style={{ marginLeft: 'auto' }} /></button>
        )}
      </div>
      <div className={css['pj-foot']}>
        <span className={css['tnum']}>{bulk ? t('p1OfP2Selected', { p1: sel.size, p2: tasks.length }) : t('p1Tasks', { p1: tasks.length }) + (tasks.length < total ? t('p1HiddenByFilters', { p1: total - tasks.length }) : '')}</span>
      </div>
      {bulk && (
        <div className={css['pj-bulk']} role="toolbar" aria-label={t('bulkActions')}>
          <span className={cx(css['t-ui'], css['c1'], css['tnum'])} style={{ padding: '0 6px 0 8px' }}>{t('p1Selected2', { p1: sel.size })}</span>
          {(['status', 'assignee', 'prio', 'due'] as FieldKind[]).map(kind => (
            <FieldPop key={kind} kind={kind} onPatch={(p) => { ops.patchMany([...sel], p) }} render={({ ref, toggle, open }) => (
              <Button variant="ghost" size="sm" ref={ref} aria-expanded={open} onClick={toggle}>{bulkLabel[kind]}<ChevronDown size={12} /></Button>
            )} />
          ))}
          <span className={css['pj-bsep']} />
          <LabelPicker value={common} onManage={onManageLabels}
            onChange={(next) => {
              const add = next.filter(x => !common.includes(x)); const remove = common.filter(x => !next.includes(x))
              for (const x of selected)
                ops.patch(x.id, { labels: [...x.labels.filter(y => !remove.includes(y)), ...add.filter(y => !x.labels.includes(y))] })
            }}
            trigger={({ ref, onClick, open }) => <Button variant="ghost" size="sm" ref={ref} aria-expanded={open} onClick={onClick}>{t('labels')}<ChevronDown size={12} /></Button>} />
          <FieldPop kind="project" onPatch={(p) => { ops.patchMany([...sel], p) }} render={({ ref, toggle, open }) => <Button variant="ghost" size="sm" ref={ref} aria-expanded={open} onClick={toggle}>{t('project')}<ChevronDown size={12} /></Button>} />
          <kit.Menu align="end" label={t('moreMenu')} trigger={({ ref, onClick }) => <Button variant="ghost" size="sm" ref={ref} icon={<G.more size={16} />} aria-label={t('moreBulkActions')} onClick={onClick} />}
            items={[
              { id: 'merge', label: t('mergeTheseTwo'), icon: G.merge, disabled: sel.size !== 2 || ops.merge === undefined, onSelect: () => { const [a, b] = [...sel] as [string, string]; ops.merge?.(a, b) } },
              { id: 'cancel', label: t('cancelTasks'), icon: G.ban, onSelect: () => { ops.askCancel?.([...sel]) } },
            ]} />
          <span className={css['pj-bsep']} />
          <Button variant="ghost" size="sm" icon={<G.trash size={16} />} onClick={() => { ((ops.askDelete ?? ops.remove) as (ids: string[]) => void)([...sel]); setSel(new Set()) }}>{t('delete')}</Button>
          <kit.IconButton icon={G.x} label={t('clearSelection')} onClick={() => { setSel(new Set()) }} />
        </div>
      )}
      <span className={css['sr']} aria-live="polite">{bulk ? t('p1Selected2', { p1: sel.size }) : ''}</span>
    </>
  )
}

function NewRow({ lead, onAdd, onClose }: { lead: ReactNode; onAdd: (title: string) => void; onClose: () => void }) {
  const t = useT()
  const [value, setValue] = useState('')
  return (
    <div className={cx(css['pj-row'], css['pj-new'])} data-focus="true">
      <span className={css['pj-chk']} />
      <span className={css['pj-cell']} style={{ pointerEvents: 'none' }}><PrioIcon prio={0} /></span>
      <span className={css['pj-id']} />
      <span className={css['pj-cell']} style={{ pointerEvents: 'none' }}>{lead}</span>
      <input autoFocus className={css['pj-newin']} value={value} placeholder={t('taskTitleEnterToCreate')} aria-label={t('newTaskTitle')}
        onChange={(e) => { setValue(e.target.value) }}
        onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter' && value.trim() !== '') { onAdd(value.trim()); setValue('') } else if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} />
    </div>
  )
}

function Row({ task: x, ops, selected, focused, peeked, anySel, place, onToggle, onFocus }:
{ task: Task
  ops: Ops
  selected: boolean
  focused: boolean
  peeked: boolean
  anySel: boolean
  place: Omit<ReturnType<RowWindow['row']>, 'aria-posinset'> & { readonly 'aria-posinset'?: number | undefined }
  onToggle: (shift: boolean) => void
  onFocus: () => void }) {
  const t = useT(); const dueText = useDueText(); const name = useName(); const personOf = usePersonOf(); const work = useWork()
  const [openPop, setOpenPop] = useState<string | null>(null)
  const trackPop = (key: string) => (isOpen: boolean): void => {
    setOpenPop(prev => (isOpen ? key : prev === key ? null : prev))
  }
  const person = personOf(x.assignee)
  const creator = personOf(x.by)
  const labelOf = (id: string) => work.labels.find(label => label.id === id)
  const tone = dueTone(x.due, x.status)
  const stop = (fn: () => void) => (e: MouseEvent) => { e.stopPropagation(); fn() }
  // A viewer reaches no property picker from the keyboard; `[data-ro]` already blocks the pointer.
  const tab = work.readOnly ? -1 : undefined
  const labelNames = x.labels.map(id => labelOf(id)?.name[0] ?? id).join(', ') || t('none')
  const hasRunningRun = work.runs.some(run => run.task === x.id && run.status === 'running')
  return (
    <div className={css['pj-row']} role="option" aria-selected={selected} {...place} data-row={x.id} data-sel={selected} data-focus={focused} data-peek={peeked} data-any={anySel} data-expanded={openPop !== null || undefined} data-done={x.status === 'done' || x.status === 'canceled'} onClick={() => { onFocus(); ops.open(x.id) }}>
      <button type="button" className={css['pj-chk']} tabIndex={tab} aria-label={t('selectTask')} aria-pressed={selected} onClick={(e) => { e.stopPropagation(); onToggle(e.shiftKey) }}><kit.Check on={selected} /></button>
      <FieldPop kind="prio" task={x} onPatch={(p) => { ops.patch(x.id, p) }} onOpenChange={trackPop('prio')} render={({ ref, toggle, open }) => (
        <button type="button" ref={ref} className={css['pj-cell']} data-cell="prio" tabIndex={tab} aria-expanded={open} aria-label={`${t('priority')}: ${prioLabel(t, x.prio)}`} onClick={stop(toggle)}><PrioIcon prio={x.prio} /></button>
      )} />
      <span className={cx(css['pj-id'], css['mono'], css['c3'], css['tnum'])}>{x.id}</span>
      <FieldPop kind="status" task={x} onPatch={(p) => { ops.patch(x.id, p) }} onOpenChange={trackPop('status')} render={({ ref, toggle, open }) => (
        <button type="button" ref={ref} className={css['pj-cell']} data-cell="status" tabIndex={tab} aria-expanded={open} aria-label={`${t('status')}: ${statusLabel(t, x.status)}`} onClick={stop(toggle)}><StatusIcon status={x.status} /></button>
      )} />
      <span className={cx(css['pj-title'], css['t-ui'], css['trunc'])}>{x.title[0]}</span>
      {x.subs !== undefined && x.subs.length > 0 && (
        <span
          className={css['pj-subquiet']}
          aria-label={t('entity.subtasksProgress', { done: x.subs.filter(s => s.done).length, total: x.subs.length })}
        >
          <ListChecks size={12} aria-hidden="true" />
          {x.subs.filter(s => s.done).length}/{x.subs.length}
        </span>
      )}
      <span className={css['pj-flags']}>
        {x.blocked === true && x.status !== 'done' && x.status !== 'canceled' && <kit.Badge v="danger"><ShieldAlert size={12} />{t('blocked')}</kit.Badge>}
        {(x.byAgent === true || (x.by !== undefined && creator?.kind === 'agent')) && (() => {
          const agentLabel = x.byAgent === true && creator?.kind !== 'agent' ? t('agent') : name(creator)
          const forId = x.forMember ?? (x.byAgent === true ? x.by : undefined)
          const forLabel = forId !== undefined ? name(personOf(forId)) : ''
          const tip = forLabel !== ''
            ? `${t('createdByP1', { p1: agentLabel })} · ${t('forMember', { name: forLabel })}`
            : t('createdByP1', { p1: agentLabel })
          return <span className={cx(css['c3'], css['pj-by'])} title={tip}><Bot size={14} /></span>
        })()}
        {x.recurring === true && <span className={css['c3']} title={t('repeatsWeekly')}><Repeat size={14} /></span>}
      </span>
      <span className={css['pj-labels']}>
        <LabelPicker value={x.labels} onChange={(v) => { ops.patch(x.id, { labels: v }) }} onOpenChange={trackPop('label')}
          trigger={({ ref, onClick, open }) => (
            <button type="button" ref={ref} className={css['pj-labelbtn']} data-cell="label" tabIndex={tab} aria-expanded={open} aria-label={`${t('labels')}: ${labelNames}`} onClick={stop(onClick)}>
              {x.labels.slice(0, 2).map(id => <span key={id} className={css['pj-label']}><LabelDot color={labelOf(id)?.hue ?? 'var(--dsw-text-3)'} />{labelOf(id)?.name[0] ?? id}</span>)}
              {x.labels.length > 2 && <span className={cx(css['pj-label'], css['c3'])}>+{x.labels.length - 2}</span>}
              {x.labels.length === 0 && <span className={cx(css['pj-label'], css['pj-labelempty'])}><Tag size={12} /></span>}
            </button>
          )} />
      </span>
      <FieldPop kind="due" task={x} onPatch={(p) => { ops.patch(x.id, p) }} onOpenChange={trackPop('due')} render={({ ref, toggle, open }) => (
        <button type="button" ref={ref} className={cx(css['pj-due'], css['tnum'])} data-cell="due" tabIndex={tab} aria-expanded={open} data-tone={tone} aria-label={`${t('dueDate')}: ${x.due === null ? t('none') : dueText(x.due)}`} onClick={stop(toggle)}>{x.due === null ? <span className={css['pj-dueempty']}>—</span> : dueText(x.due)}</button>
      )} />
      <FieldPop kind="assignee" task={x} onPatch={(p) => { ops.patch(x.id, p) }} onOpenChange={trackPop('assignee')} render={({ ref, toggle, open }) => (
        <button type="button" ref={ref} className={css['pj-cell']} data-cell="assignee" tabIndex={tab} aria-expanded={open} aria-label={`${t('assignee')}: ${person === undefined ? t('unassigned') : name(person)}`} onClick={stop(toggle)}><Who id={x.assignee} size={20} /></button>
      )} />
      <span className={css['pj-acts']} data-flip={x.assignee !== null} onClick={(e) => { e.stopPropagation() }}>
        <kit.IconButton icon={G.panelRight} size="xs" label={t('openInSidePeek')} onClick={() => { ops.open(x.id) }} />
        {!work.readOnly && person?.kind === 'agent' && x.status !== 'done' && x.status !== 'canceled' && !hasRunningRun && <kit.IconButton icon={G.play} size="xs" label={t('startARunWithP1', { p1: name(person) })} onClick={() => { ops.open(x.id, true) }} />}
        <kit.Menu align="end" label={t('moreMenu')} onOpenChange={trackPop('more')} trigger={({ ref, onClick, open }) => <kit.IconButton aria-expanded={open} icon={G.more} size="xs" label={t('moreMenu')} onClick={onClick} ref={ref} />}
          items={[
            { id: 'link', label: t('copyLink'), icon: G.copy, onSelect: () => { void navigator.clipboard.writeText(`#/projects/${x.id}`) } },
            ...work.readOnly ? [] : [
              { id: 'dup', label: t('duplicate2'), icon: CopyPlus, onSelect: () => { ops.add(t('p1Copy', { p1: x.title[0] }), { project: x.project, status: x.status, assignee: x.assignee, labels: x.labels, prio: x.prio, due: x.due, start: x.start }) } },
              { type: 'sep' },
              { id: 'del', label: t('delete2'), icon: G.trash, danger: true, onSelect: () => { ((ops.askDelete ?? ops.remove) as (ids: string[]) => void)([x.id]) } },
            ] satisfies kit.MenuEntry[],
          ]} />
      </span>
    </div>
  )
}
