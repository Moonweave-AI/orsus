/** Task status glyph shared by every surface that lists tasks. */
import type { CSSProperties } from 'react'

/** Workflow status of a task. */
export type TaskStatusIconStatus = 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'

const STATUS_COLOR: Record<TaskStatusIconStatus, string> = {
  backlog: 'var(--dsw-text-3)', todo: 'var(--dsw-text-2)', progress: 'var(--dsw-accent-dot)', review: 'var(--dsw-accent-dot)', done: 'var(--dsw-success-fg)', canceled: 'var(--dsw-danger-fg)',
}

/**
 * Status glyph: dashed ring (backlog), ring (todo), half pie (in progress), three-quarter pie (review), check (done), cross (canceled).
 * @param props.status - task status.
 * @param props.size - edge in px.
 * @returns the glyph.
 */
export function TaskStatusIcon({ status, size = 16 }: { status: TaskStatusIconStatus; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'data-icon': '', 'aria-hidden': true as const, style: { color: STATUS_COLOR[status] } as CSSProperties }
  if (status === 'backlog') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" strokeDasharray="2.2 2.2" /></svg>
  if (status === 'todo') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" /></svg>
  if (status === 'progress') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" /><path d="M8 4.2a3.8 3.8 0 0 1 0 7.6z" fill="currentColor" /></svg>
  if (status === 'review') return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" /><path d="M8 4.2a3.8 3.8 0 1 1-3.8 3.8H8z" fill="currentColor" /></svg>
  if (status === 'done') return <svg {...common}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M5 8.2l2.1 2.1L11 6.1" stroke="var(--dsw-bg-canvas)" strokeLinecap="round" strokeLinejoin="round" /></svg>
  return <svg {...common}><circle cx="8" cy="8" r="6" stroke="currentColor" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" strokeLinecap="round" /></svg>
}
