/** Task detail peek: title, properties, description, sub-tasks, and relations, with the task actions menu. */

import { useEffect, useState, type ReactNode } from 'react'
import { ShieldAlert } from 'lucide-react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { ActorName } from './Activity.tsx'
import { dueTone, fieldSpec, prioLabel, statusLabel, useDueText, type FieldKind } from './cells.tsx'
import { LabelChip } from './ManageLabels.tsx'
import { LabelPicker } from './Labels.tsx'
import { PrioIcon, projectIcon, StatusIcon, Who } from './parts.tsx'
import { ChangeNotice, RelationsEditor, Subtasks, TaskAttachments, TaskComments, TaskRunCard } from './PeekParts.tsx'
import { isoOf, offsetOf } from './Dialogs.tsx'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = lab

/** Props of {@link Peek}. */
export interface PeekProps {
  task: Task
  all: Task[]
  onPatch: (p: Partial<Task>) => void
  onClose: () => void
  /** Moves to the next (1) or previous (-1) task of the list. */
  onNav: (dir: 1 | -1) => void
  onOpen: (id: string) => void
  /** Entries of the more menu. */
  menu?: lab.MenuEntry[] | undefined
  onManageLabels?: (() => void) | undefined
  onMilestones?: (() => void) | undefined
  /** Opens a workspace document by id or title. */
  openDoc?: ((ref: string) => void) | undefined
}

/**
 * The peek panel content.
 * @param props - see {@link PeekProps}.
 * @returns the peek.
 */
export function Peek({ task: x, all, onPatch, onClose, onNav, onOpen, menu, onManageLabels, onMilestones, openDoc }: PeekProps) {
  const t = useT(); const work = useWork(); const fmt = useFmtDate()
  const dueText = useDueText(); const name = useName(); const personOf = usePersonOf()
  const push = lab.useLabToast()
  const [seen, setSeen] = useState(x.rev ?? 0)
  useEffect(() => { setSeen(x.rev ?? 0) }, [x.id])
  const projects = work.projects.filter(p => p.status === 'active')
  const p = personOf(x.assignee)
  const project = work.projects.find(q => q.id === x.project)
  const milestones = work.milestones.filter(m => m.project === x.project).sort((a, b) => a.at - b.at)
  const ms = milestones.find(m => m.id === x.milestone)
  const spec = (k: FieldKind) => fieldSpec(k, x, onPatch, { t, fmt, people: work.people, projects, name })
  const sel = (k: 'status' | 'prio' | 'project', label: string, display: ReactNode) => {
    const f = spec(k)
    return <lab.InlineProperty kind="select" label={label} value={f.value[0] as string} options={f.options} onChange={f.set} display={display} />
  }
  return (
    <lab.PeekFrame onPrev={() => { onNav(-1) }} onNext={() => { onNav(1) }} onCopy={() => { void navigator.clipboard.writeText(`#/projects/${x.id}`); push({ v: 'success', title: t('linkCopied') }) }}
      onClose={onClose}
      actions={menu === undefined ? undefined : <lab.Menu align="end" label={t('moreMenu')} trigger={({ ref, onClick }) => <lab.IconButton ref={ref} icon={G.more} size="xs" label={t('moreMenu')} onClick={onClick} />} items={menu} />}
      footer={<lab.KeyHintBar hints={[{ keys: ['J', 'K'], label: t('move') }, { keys: ['Esc'], label: t('close') }]} />}>
      <div className={css['pj-peekbody']}>
        <ChangeNotice task={x} seen={seen} onSeen={() => { setSeen(x.rev ?? 0) }} />
        <div className={cx(css['col'])} style={{ gap: 0 }}>
          <div className={cx(css['row'], css['gap2'])}>
            <span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span>
            {x.blocked === true && <lab.Badge v="danger"><ShieldAlert size={11} strokeWidth={1.75} />{t('blocked')}</lab.Badge>}
            {x.status === 'canceled' && <lab.Badge>{t('canceled')}</lab.Badge>}
            <span className={css['grow']} />
            {x.by !== undefined && <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])}>{t('createdBy2')} <ActorName id={x.by} /></span>}
          </div>
          {x.canceledReason !== undefined && x.canceledReason !== '' && <p className={cx(css['t-caption'], css['c3'])} style={{ margin: 0 }}>{t('canceledBecause')}{x.canceledReason}</p>}
          <lab.InlineText as="h2" className={cx(css['t-title'], css['pj-ptitle'])} value={x.title[0]} placeholder={t('taskTitle')} ariaLabel={t('taskTitle')}
            onCommit={(v) => { const n = v.trim().slice(0, 200); if (n !== '' && n !== x.title[0]) onPatch({ title: [n, n] }) }} />
          <lab.PropertyGrid>
            {sel('status', t('status'), <span className={cx(css['row'], css['gap2'])}><StatusIcon status={x.status} /><span>{statusLabel(t, x.status)}</span></span>)}
            {sel('prio', t('priority'), <span className={cx(css['row'], css['gap2'])}><PrioIcon prio={x.prio} /><span>{prioLabel(t, x.prio)}</span></span>)}
            <lab.InlineProperty kind="person" label={t('assignee')} value={[x.assignee ?? 'none']} options={spec('assignee').options}
              onChange={(v) => { spec('assignee').set(v[0] as string) }}
              display={<span className={cx(css['row'], css['gap2'])}><Who id={x.assignee} size={20} live /><span>{p === undefined ? t('unassigned') : name(p)}</span>{p?.kind === 'agent' && <lab.Badge>{t('agent2')}</lab.Badge>}</span>} />
            <lab.InlineProperty kind="date" label={t('dueDate')} value={x.due === null ? null : isoOf(work.today, x.due)} locale={work.locale}
              onChange={(v) => { onPatch({ due: v === null ? null : offsetOf(work.today, v) }) }}
              display={x.due === null ? <span className={css['c3']}>{t('setDate')}</span> : <span className={cx(css['pj-due'], css['tnum'])} data-tone={dueTone(x.due, x.status)} style={{ padding: 0 }}>{dueText(x.due)}</span>} />
            {sel('project', t('project'), <span className={cx(css['row'], css['gap2'])}><lab.I icon={projectIcon(x.project)} size={16} /><span>{project === undefined ? x.project : project.name[0]}</span></span>)}
            <lab.PropertyRow label={t('labels')}>
              <LabelPicker value={x.labels} onChange={(v) => { onPatch({ labels: v }) }} onManage={onManageLabels}
                trigger={({ ref, onClick, open }) => (
                  <button ref={ref} type="button" className={css['pj-ipval']} aria-haspopup="listbox" aria-expanded={open} onClick={onClick}>
                    {x.labels.length > 0 ? <span className={css['pj-ipchips']}>{x.labels.map(k => <LabelChip key={k} id={k} />)}</span> : <span className={css['c4']}>{t('addLabels')}</span>}
                  </button>
                )} />
            </lab.PropertyRow>
            <lab.InlineProperty kind="select" label={t('milestone')} value={x.milestone ?? 'none'} placeholder={t('none')}
              options={[{ id: 'none', label: t('noMilestone') }, ...milestones.map(m => ({ id: m.id, label: m.title[0], sub: fmt(m.at) })), { id: '__new', label: t('newMilestone'), icon: G.plus }]}
              onChange={(v) => { if (v === '__new') onMilestones?.(); else onPatch({ milestone: v === 'none' ? null : v }) }}
              display={ms === undefined ? <span className={css['c3']}>{t('none')}</span> : <span className={cx(css['row'], css['gap2'])}><span className={css['pj-diamond']} />{ms.title[0]}</span>} />
            <lab.InlineProperty kind="number" label={t('estimate')} value={x.est ?? null} unit={t('pts')} onChange={(v) => { onPatch({ est: v }) }} placeholder={t('setEstimate')} />
          </lab.PropertyGrid>
          <TaskRunCard task={x} onPatch={onPatch} openDoc={openDoc} />
          <h3 className={cx(css['pj-sh'], css['t-ui'], css['c1'])}>{t('description')}</h3>
          <lab.InlineText multiline className={cx(css['t-body'], css['c2'], css['pj-desc'])} value={x.desc === undefined ? '' : x.desc[0]} placeholder={t('addADescription')} ariaLabel={t('description')}
            onCommit={(v) => { if (v !== (x.desc?.[0] ?? '')) onPatch({ desc: [v, v] }) }} />
          <Subtasks task={x} />
          <RelationsEditor task={x} all={all} onPatch={onPatch} onOpen={onOpen} />
          <TaskAttachments task={x} />
          <TaskComments task={x} />
        </div>
      </div>
    </lab.PeekFrame>
  )
}
