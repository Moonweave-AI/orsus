/** Small shared pieces of the task views: status and priority glyphs, the assignee avatar, and label dots. */

import type { CSSProperties } from 'react'
import {
  BookOpen, CreditCard, Diamond, FolderKanban, Gauge, Pencil, Rocket, Server, ShieldCheck, Users, type LucideIcon,
} from 'lucide-react'
import { TaskStatusIcon, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { G } from './icons.tsx'
import type { Prio, Project, Status } from './model.tsx'
import { usePersonOf, useT } from './model.tsx'
import css from './projects.module.css'

const PROJECT_ICONS: Readonly<Record<string, LucideIcon>> = {
  launch: Rocket,
  onboard: Users,
  finance: CreditCard,
  kb: BookOpen,
}

const FALLBACK_PROJECT_ICONS: readonly LucideIcon[] = [
  Rocket,
  CreditCard,
  Users,
  Gauge,
  ShieldCheck,
  BookOpen,
  Server,
  FolderKanban,
]

/**
 * Icon component for a project id, matching well-known workspace projects and falling back deterministically.
 * @param id - project id.
 * @returns a Lucide icon component.
 */
export function projectIcon(id: string): LucideIcon {
  const direct = PROJECT_ICONS[id]
  if (direct !== undefined) return direct
  const lower = id.toLowerCase()
  if (lower.includes('launch') || lower.includes('release') || lower.includes('ship')) return Rocket
  if (lower.includes('finance') || lower.includes('bill') || lower.includes('book')) return CreditCard
  if (lower.includes('onboard') || lower.includes('customer') || lower.includes('team')) return Users
  if (lower.includes('build') || lower.includes('perf') || lower.includes('speed')) return Gauge
  if (lower.includes('sec') || lower.includes('auth') || lower.includes('review')) return ShieldCheck
  if (lower.includes('doc') || lower.includes('kb') || lower.includes('help')) return BookOpen
  if (lower.includes('server') || lower.includes('infra') || lower.includes('ops')) return Server
  if (id.trim() === '') return FolderKanban
  let hash = 0
  for (const ch of id) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return FALLBACK_PROJECT_ICONS[hash % FALLBACK_PROJECT_ICONS.length] ?? FolderKanban
}

/** Status ids in list order. */
export const STATUSES: Status[] = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled']

/** Task status glyph; `status` is the task's status and `size` the edge in px. */
export const StatusIcon = TaskStatusIcon

/**
 * Priority glyph: three bars; urgent is a filled warning square.
 * @param props.prio - 0 none, 1 urgent to 4 low.
 * @param props.size - edge in px.
 * @returns the glyph.
 */
export function PrioIcon({ prio, size = 16 }: { prio: Prio; size?: number }) {
  if (prio === 1) return <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden><rect x="2" y="2" width="12" height="12" rx="3" fill="var(--dsw-warn-dot)" /><path d="M8 4.8v3.6" stroke="var(--dsw-bg-canvas)" strokeWidth="1.6" strokeLinecap="round" /><circle cx="8" cy="10.9" r=".95" fill="var(--dsw-bg-canvas)" /></svg>
  const on = prio === 0 ? 0 : 5 - prio
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      {prio === 0
        ? <path d="M3 8h10" stroke="var(--dsw-text-disabled)" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="1.6 2.6" />
        : [4.5, 8, 11.5].map((y, index) => (
          <rect key={y} x={2.5 + index * 4} y={11.5 - (index + 1) * 3} width="2.5" height={(index + 1) * 3} rx="0.8" fill={index < on ? 'var(--dsw-text-2)' : 'var(--dsw-text-3)'} opacity={index < on ? 1 : 0.5} />
        ))}
    </svg>
  )
}

/**
 * Person or agent avatar; an agent always carries its state dot and a person none; no person renders the empty unassigned ring.
 * @param props.id - person id or null.
 * @param props.size - edge in px.
 * @param props.unassigned - accessible name of the empty ring.
 * @param props.live - whether to request the animated agent avatar renderer.
 * @param props.activity - fixed activity of an agent, in place of its current one.
 * @returns the avatar.
 */
export function Who({ id, size = 20, unassigned = '', live, activity }: {
  id: string | null
  size?: number
  unassigned?: string
  live?: boolean
  activity?: kit.Activity
}) {
  const person = usePersonOf()(id)
  if (person === undefined) return <span className={css['pj-unassigned']} style={{ width: size, height: size }} aria-label={unassigned} />
  return (
    <kit.PersonAvatar
      id={person.id}
      name={person.name[1]}
      kind={person.kind}
      {...(person.avatar === undefined ? {} : { avatar: person.avatar })}
      presence
      size={size}
      {...(live === undefined ? {} : { live })}
      {...(activity === undefined ? {} : { activity })}
    />
  )
}

/** Label color dot. */
export function LabelDot({ color }: { color: string }) {
  return <span className={css['dot']} style={{ background: color, width: 8, height: 8 }} />
}

/** Keyboard key cap shown in hints and buttons. */
export function Kbd({ k, style }: { k: string; style?: CSSProperties }) {
  return <span className={css['kbd']} style={style}>{k}</span>
}

/**
 * Render the trailing More menu cell for a project row in Table and Timeline views.
 * @param props - target project, row action callbacks, and read-only flag.
 * @returns the trailing action span element.
 */
export function ProjectRowActions({
  project,
  onViewTasks,
  onMilestones,
  onEdit,
  onOpenChange,
  ro,
}: {
  readonly project: Project
  readonly onViewTasks: (project: Project) => void
  readonly onMilestones: (project: Project) => void
  readonly onEdit: (project: Project) => void
  readonly onOpenChange?: ((open: boolean) => void) | undefined
  readonly ro: boolean
}) {
  const t = useT()
  return (
    <span className={css['pj-pr-rowacts']} onClick={(event) => { event.stopPropagation() }}>
      <kit.Menu
        align="end"
        label={t('projectActions')}
        onOpenChange={onOpenChange}
        trigger={({ ref, onClick, open }) => (
          <kit.IconButton ref={ref} aria-expanded={open} icon={G.more} size="xs" label={t('projectActions')} onClick={onClick} />
        )}
        items={[
          { id: 'open', label: t('viewTasks'), icon: G.external, onSelect: () => { onViewTasks(project) } },
          { id: 'ms', label: t('milestones'), icon: Diamond, disabled: ro, onSelect: () => { onMilestones(project) } },
          { id: 'edit', label: t('editProject'), icon: Pencil, disabled: ro, onSelect: () => { onEdit(project) } },
        ]}
      />
    </span>
  )
}
