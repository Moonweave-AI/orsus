/** Project cards: health, goal link, progress, people and the next milestone. */

import { CalendarDays, Diamond, Pencil, Target, Users } from 'lucide-react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { isActiveWorkTask } from '../model.ts'
import { projectIcon } from './parts.tsx'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Project, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = lab

const HEALTH = { on: ['success', 'health.on'], risk: ['warning', 'health.risk'], off: ['danger', 'health.off'] } as const

/**
 * Grid of project cards.
 * @param props.tasks - visible tasks, for progress.
 * @param props.onOpen - opens the project detail drawer.
 * @param props.onViewTasks - optional shortcut that switches to the Tasks tab filtered to this project.
 * @param props.onEdit - opens the project settings.
 * @param props.onMilestones - opens the milestones dialog.
 * @param props.ro - true when the viewer cannot edit.
 * @returns the grid.
 */
export function
ProjectCards({ tasks, onOpen, onViewTasks, onEdit, onMilestones, ro }:
{ tasks: readonly Task[]
  onOpen: (p: Project) => void
  onViewTasks?: (p: Project) => void
  onEdit: (p: Project) => void
  onMilestones: (p: Project) => void
  ro?:
  boolean }) {
  const t = useT(); const fmt = useFmtDate(); const name = useName(); const personOf = usePersonOf(); const work = useWork()
  return (
    <div className={css['pj-pgrid']}>
      {work.projects.filter(p => p.status !== 'trashed').map((p) => {
        const archived = p.status === 'archived'
        const own = tasks.filter(x => x.project === p.id && isActiveWorkTask(x))
        const done = own.filter(x => x.status === 'done').length
        const running = own.filter(x => x.status === 'progress' || x.status === 'review').length
        const next = work.milestones.filter(m => m.project === p.id).sort((a, b) => a.at - b.at)[0]
        const [tone, health] = HEALTH[p.health]
        const stackPeople = p.members.map((memberId) => {
          const member = personOf(memberId)
          return {
            id: memberId,
            name: member === undefined ? memberId : name(member),
            kind: member?.kind ?? 'human',
            ...(member?.avatar === undefined ? {} : { avatar: member.avatar }),
            ...(member?.online === true ? { online: true } : {}),
          }
        })
        return (
          <div key={p.id} className={css['pj-pwrap']} data-archived={archived || undefined}>
            <button type="button" className={css['pj-pcard']} onClick={() => { onOpen(p) }} aria-label={p.name[0]}>
              <span className={cx(css['row'], css['gap3'])} style={{ width: '100%' }}>
                <span className={css['pj-picon']}><lab.I icon={projectIcon(p.id)} size={16} /></span>
                <span className={cx(css['t-ui'], css['c1'], css['grow'], css['trunc'])} style={{ textAlign: 'left', fontSize: 14 }}>{p.name[0]}</span>
                <span style={{ marginRight: 28 }}><lab.Badge v={tone} dot={tone}>{t(health)}</lab.Badge></span>
              </span>
              <span className={css['pj-goal']}><Target size={14} /><span className={cx(css['t-ui-reg'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>{p.goal ? p.goal[0] : t('noGoalLinked')}</span><span className={cx(css['t-caption'], css['c3'], css['trunc'])}>{p.kr ? p.kr[0] : ''}</span></span>
              <span className={css['col']} style={{ width: '100%', gap: 6 }}>
                <span className={cx(css['row'], css['t-caption'], css['c3'], css['tnum'])}><span className={css['grow']} style={{ textAlign: 'left' }}>{t('p1Of', { p1: done, p2: own.length })}</span><span>{t('p1Active', { p1: running })}</span></span>
                <span className={cx(css['pj-prog'], css['pj-prog-lg'])} aria-hidden><span style={{ width: `${own.length ? (done / own.length) * 100 : 0}%` }} /></span>
              </span>
              <span className={cx(css['row'], css['gap3'], css['pj-pfoot'])}>
                <span className={cx(css['row'], css['gap2'])}>
                  <lab.AvatarStack people={stackPeople} max={4} size={20} />
                  <span className={cx(css['t-caption'], css['c2'], css['row'], css['gap1'])}><Users size={12} />{t('p1People', { p1: p.members.length })}</span>
                </span>
                <span className={css['grow']} />
                {next && <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'], css['tnum'])}><Diamond size={12} />{next.title[0]} · {fmt(next.at)}</span>}
                <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'], css['tnum'])}><CalendarDays size={12} />{fmt(p.due)}</span>
              </span>
              <span className={css['sr']}>{name(personOf(p.lead))}</span>
            </button>
            <span className={css['pj-pmenu']} onClick={(e) => { e.stopPropagation() }}>
              <lab.Menu align="end" label={t('projectActions')} trigger={({ ref, onClick }) => <lab.IconButton icon={G.more} size="xs" label={t('projectActions')} onClick={onClick} ref={ref} />}
                items={[
                  { id: 'open', label: t('viewTasks'), icon: G.external, onSelect: () => { (onViewTasks ?? onOpen)(p) } },
                  { id: 'ms', label: t('milestones'), icon: Diamond, onSelect: () => { onMilestones(p) } },
                  { id: 'edit', label: t('editProject'), icon: Pencil, disabled: ro === true, onSelect: () => { onEdit(p) } },
                ]} />
            </span>
            {archived && <span className={cx(css['pj-archtag'], css['t-caption'])}>{t('archived')}</span>}
          </div>
        )
      })}
    </div>
  )
}
