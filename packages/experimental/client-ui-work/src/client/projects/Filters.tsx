/** Task filters: the filter model and the applied-filter chips with their add menu. */

import type { ReactNode } from 'react'
import { ChevronDown, ListFilter, X } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { prioLabel, statusLabel } from './cells.tsx'
import { LabelDot, PrioIcon, projectIcon, STATUSES, StatusIcon, Who } from './parts.tsx'
import { useName, useT, useWork, type Prio, type Task } from './model.tsx'
import css from './projects.module.css'

export type FKey = 'status' | 'assignee' | 'project' | 'prio' | 'label'
export type Filters = Record<FKey, Set<string>>

/** Filters with nothing selected. */
export const emptyFilters = ():
Filters => ({ status: new Set(), assignee: new Set(), project: new Set(), prio: new Set(), label: new Set() })

/** Number of selected filter values. */
export const filterCount = (f: Filters): number => (Object.values(f)).reduce((n, set) => n + set.size, 0)

/**
 * Keep the tasks that match every filter group and the search text.
 * @param tasks - candidates.
 * @param f - selected values per group; an empty group keeps everything.
 * @param q - search text matched against id and title.
 * @returns the matching tasks.
 */
export const applyFilters = (tasks: readonly Task[], f: Filters, q: string): Task[] => tasks.filter(x => (
  (f.status.size === 0 || f.status.has(x.status)) && (f.assignee.size === 0 || f.assignee.has(x.assignee ?? 'none')) && (f.project.size === 0 || f.project.has(x.project))
  && (f.prio.size === 0 || f.prio.has(`${x.prio}`)) && (f.label.size === 0 || x.labels.some(label => f.label.has(label)))
  && (q.trim() === '' || `${x.id} ${x.title[0]}`.toLowerCase().includes(q.trim().toLowerCase()))
))

function useGroupDefs(tasks: readonly Task[]) {
  const t = useT(); const work = useWork(); const name = useName()
  const count = (fn: (x: Task) => boolean) => tasks.filter(fn).length
  return [
    { key: 'status' as FKey, label: t('status'), items: STATUSES.map(s => ({ id: s as string, label: statusLabel(t, s), lead: <StatusIcon status={s} size={14} />, n: count(x => x.status === s) })) },
    { key: 'assignee' as FKey, label: t('assignee'), items: [...work.people.map(p => ({ id: p.id, label: name(p), lead: <Who id={p.id} size={16} />, n: count(x => x.assignee === p.id) })), { id: 'none', label: t('unassigned'), lead: <Who id={null} size={16} />, n: count(x => !x.assignee) }] },
    { key: 'project' as FKey, label: t('project'), items: work.projects.filter(p => p.status === 'active').map(p => ({ id: p.id, label: p.name[0], lead: <kit.I icon={projectIcon(p.id)} size={14} />, n: count(x => x.project === p.id) })) },
    { key: 'prio' as FKey, label: t('priority'), items: ([1, 2, 3, 4, 0] as Prio[]).map(p => ({ id: `${p}`, label: prioLabel(t, p), lead: <PrioIcon prio={p} size={14} />, n: count(x => x.prio === p) })) },
    { key: 'label' as FKey, label: t('labels'), items: work.labels.map(label => ({ id: label.id, label: label.name[0], lead: <LabelDot color={label.hue} />, n: count(x => x.labels.includes(label.id)) })) },
  ]
}

/**
 * Applied filters as removable chips; the dashed add chip lists every group with counts.
 * @param props.tasks - tasks the counts come from.
 * @param props.filters - selected values.
 * @param props.setFilters - receives the new selection.
 * @param props.extra - node after the chips.
 * @param props.counting - the counts are not known yet.
 * @param props.onOpen - called when a list of values opens.
 * @returns the chip row.
 */
export function
FilterChips({ tasks, filters, setFilters, extra, counting = false, onOpen }:
{
  tasks: readonly Task[]
  filters: Filters
  setFilters: (f: Filters) => void
  extra?: ReactNode
  counting?: boolean
  onOpen?: (() => void) | undefined
}) {
  const t = useT()
  const defs = useGroupDefs(tasks)
  const active = defs.filter(g => filters[g.key].size > 0)
  const all = new Set<string>(defs.flatMap(g => [...filters[g.key]].map(id => `${g.key}:${id}`)))
  return (
    <div className={css['pj-chips']} role="group" aria-label={t('appliedFilters')}>
      {active.map((g) => {
        const names = g.items.filter(item => filters[g.key].has(item.id)).map(item => item.label)
        return (
          <span key={g.key} className={css['pj-chip']} data-on="true">
            <kit.Picker<string> multiple searchable width={280} ariaLabel={g.label} searchPlaceholder={t('filterBy')}
              options={g.items.map(item => ({ id: item.id, label: item.label, art: item.lead, hint: counting ? '…' : String(item.n) }))}
              value={[...filters[g.key]]}
              onChange={(v) => { setFilters({ ...filters, [g.key]: new Set(v) }) }}
              trigger={({ ref, onClick }) => <button ref={ref} type="button" className={css['pj-chip-b']} onClick={() => { onOpen?.(); onClick() }}>{g.label}<span className={css['pj-chip-v']}>{names.length > 2 ? t('p1Selected', { p1: names.length }) : names.join(', ')}</span></button>} />
            <button type="button" className={css['x']} style={{ width: 22, height: 22 }} aria-label={t('removeP1Filter', { p1: g.label })} onClick={() => { setFilters({ ...filters, [g.key]: new Set() }) }}><X size={12} /></button>
          </span>
        )
      })}
      <kit.Picker<string> multiple searchable width={300} ariaLabel={t('addFilter')} searchPlaceholder={t('filterBy')} clearLabel={t('clearAll')}
        options={defs.flatMap(g => g.items.map(item => ({ id: `${g.key}:${item.id}`, label: item.label, art: item.lead, hint: counting ? '…' : String(item.n), group: g.label })))} value={[...all]}
        onChange={(v) => {
          const next = emptyFilters()
          for (const id of v) { const [key, ...rest] = id.split(':'); next[key as FKey].add(rest.join(':')) }
          setFilters(next)
        }}
        trigger={({ ref, onClick, open }) => (
          <Button ref={ref} variant="ghost" size="sm" data-filter-add data-testid="pj-filter-add" aria-expanded={open} onClick={() => { onOpen?.(); onClick() }}>
            <ListFilter size={14} />{active.length === 0 ? t('filter') : <span className={css['sr']}>{t('filter')}</span>}{active.length > 0 && <ChevronDown size={12} />}
          </Button>
        )} />
      {extra}
    </div>
  )
}
