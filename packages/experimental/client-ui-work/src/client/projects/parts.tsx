/** Small shared pieces of the task views: status and priority glyphs, the assignee avatar, and label dots. */

import type { CSSProperties } from 'react'
import { BookOpen, FolderKanban, Receipt, Rocket, UserPlus, type LucideIcon } from 'lucide-react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { Prio, Status } from './model.tsx'
import { usePersonOf } from './model.tsx'
import css from './projects.module.css'

const PROJECT_ICONS: Readonly<Record<string, LucideIcon>> = {
  launch: Rocket,
  onboard: UserPlus,
  finance: Receipt,
  kb: BookOpen,
}

/**
 * Icon component for a project id, falling back to `FolderKanban`.
 * @param id - project id.
 * @returns a Lucide icon component.
 */
export function projectIcon(id: string): LucideIcon {
  return PROJECT_ICONS[id] ?? FolderKanban
}

/** Status ids in list order. */
export const STATUSES: Status[] = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled']

const STATUS_COLOR: Record<Status, string> = {
  backlog: 'var(--dsw-text-3)', todo: 'var(--dsw-text-2)', progress: 'var(--dsx-accent-text)', review: 'var(--dsx-accent-text)', done: 'var(--dsw-success-fg)', canceled: 'var(--dsw-danger-fg)',
}

/**
 * Status glyph: dashed ring (backlog), ring (todo), half pie (in progress), three-quarter pie (review), check (done), cross (canceled).
 * @param props.status - task status.
 * @param props.size - edge in px.
 * @returns the glyph.
 */
export function StatusIcon({ status, size = 16 }: { status: Status; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true as const, style: { color: STATUS_COLOR[status] } as CSSProperties }
  if (status === 'backlog') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 2.2" /></svg>
  if (status === 'todo') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" /></svg>
  if (status === 'progress') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" /><path d="M8 4.2a3.8 3.8 0 0 1 0 7.6z" fill="currentColor" /></svg>
  if (status === 'review') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" /><path d="M8 4.2a3.8 3.8 0 1 1-3.8 3.8H8z" fill="currentColor" /></svg>
  if (status === 'done') return <svg {...common}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M5 8.2l2.1 2.1L11 6.1" stroke="var(--dsw-bg-canvas)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
}

/**
 * Priority glyph: three bars; urgent is a filled warning square.
 * @param props.prio - 0 none, 1 urgent to 4 low.
 * @param props.size - edge in px.
 * @returns the glyph.
 */
export function PrioIcon({ prio, size = 16 }: { prio: Prio; size?: number }) {
  if (prio === 1) return <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden><rect x="2" y="2" width="12" height="12" rx="3" fill="var(--dsx-warn-dot)" /><path d="M8 4.8v3.6" stroke="var(--dsw-bg-canvas)" strokeWidth="1.6" strokeLinecap="round" /><circle cx="8" cy="10.9" r=".95" fill="var(--dsw-bg-canvas)" /></svg>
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
 * Person or agent avatar; no person renders the empty unassigned ring.
 * @param props.id - person id or null.
 * @param props.size - edge in px.
 * @param props.unassigned - accessible name of the empty ring.
 * @param props.live - whether to request the animated agent avatar renderer.
 * @returns the avatar.
 */
export function Who({ id, size = 20, unassigned = '', live }: { id: string | null; size?: number; unassigned?: string; live?: boolean }) {
  const person = usePersonOf()(id)
  if (person === undefined) return <span className={css['pj-unassigned']} style={{ width: size, height: size }} aria-label={unassigned} />
  return (
    <lab.PersonAvatar
      id={person.id}
      name={person.name[1]}
      kind={person.kind}
      {...(person.avatar === undefined ? {} : { avatar: person.avatar })}
      {...(person.online === true ? { online: true } : {})}
      size={size}
      {...(live === undefined ? {} : { live })}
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
