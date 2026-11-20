/** StatusChip: status colour + glyph + caller-localized label. Never colour alone. */
import { cx } from './cx.ts'
import css from './StatusChip.module.css'

export type Status = 'queued' | 'running' | 'needs-you' | 'done' | 'failed' | 'paused' | 'probation' | 'offboarding' | 'draft' | 'archived'

/** Every status in display order (catalog and pickers). */
export const statuses: readonly Status[] = ['queued', 'running', 'needs-you', 'done', 'failed', 'paused', 'probation', 'offboarding', 'draft', 'archived']

function Glyph({ status }: { status: Status }) {
  const base = { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  switch (status) {
    case 'queued': return <svg {...base}><circle cx="8" cy="8" r="5.2" /></svg>
    case 'running': return <svg {...base} className={css.spin}><circle cx="8" cy="8" r="5.2" strokeOpacity="0.28" /><path d="M13.2 8A5.2 5.2 0 0 0 8 2.8" /></svg>
    case 'needs-you': return <svg {...base}><circle cx="8" cy="8" r="5.6" fill="currentColor" stroke="none" /><path d="M8 5.2v3.2M8 10.8h.01" style={{ stroke: 'var(--ds-chip-bg)' }} strokeWidth="1.7" /></svg>
    case 'done': return <svg {...base}><circle cx="8" cy="8" r="5.6" /><path d="m5.6 8.2 1.8 1.8 3-3.4" /></svg>
    case 'failed': return <svg {...base}><circle cx="8" cy="8" r="5.6" /><path d="m5.9 5.9 4.2 4.2M10.1 5.9 5.9 10.1" /></svg>
    case 'paused': return <svg {...base}><path d="M6 4.6v6.8M10 4.6v6.8" /></svg>
    case 'probation': return <svg {...base} strokeDasharray="2.2 2.2"><circle cx="8" cy="8" r="5.4" /></svg>
    case 'offboarding': return <svg {...base}><path d="M3.5 12.5l9-9M3.5 8l4.5-4.5M8 12.5l4.5-4.5" /></svg>
    case 'draft': return <svg {...base} strokeDasharray="2.4 2.2"><rect x="3.2" y="3.2" width="9.6" height="9.6" rx="2" /></svg>
    case 'archived': return <svg {...base}><rect x="2.8" y="3.4" width="10.4" height="3" rx="1" /><path d="M3.8 6.4v5.2a1 1 0 0 0 1 1h6.4a1 1 0 0 0 1-1V6.4M6.6 8.8h2.8" /></svg>
  }
}

/**
 * Render a status chip.
 * @param props.status - which status (drives colour and glyph).
 * @param props.label - localized text; required so the chip never relies on colour alone.
 * @param props.count - optional trailing count (needs-you queues).
 */
export function StatusChip({ status, label, count, className }: { status: Status; label: string; count?: number | undefined; className?: string | undefined }) {
  return (
    <span className={cx(css.chip, className)} data-status={status}>
      <Glyph status={status} />
      <span className={css.label}>{label}</span>
      {count !== undefined && <span className={css.count}>{count}</span>}
    </span>
  )
}
