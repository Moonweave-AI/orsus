/** StatusChip: status colour + glyph + caller-localized label. Never colour alone. */
import clsx from 'clsx'
import css from './StatusChip.module.css'

/** Supported workflow and resident lifecycle statuses. */
export type StatusChipStatus =
  | 'queued' | 'running' | 'needs-you' | 'done' | 'failed'
  | 'paused' | 'probation' | 'offboarding' | 'draft' | 'archived'

/** Every status in display order. */
export const STATUS_CHIP_STATUSES: readonly StatusChipStatus[] = [
  'queued', 'running', 'needs-you', 'done', 'failed',
  'paused', 'probation', 'offboarding', 'draft', 'archived',
]

function Glyph({ status }: { status: StatusChipStatus }) {
  const base = {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  }
  switch (status) {
    case 'queued': return <svg {...base}><circle cx="8" cy="8" r="5.2" /></svg>
    case 'running': return <svg {...base} className={css.spin}><circle cx="8" cy="8" r="5.2" strokeOpacity="0.28" /><path d="M13.2 8A5.2 5.2 0 0 0 8 2.8" /></svg>
    case 'needs-you': return <svg {...base}><circle cx="8" cy="8" r="5.6" fill="currentColor" stroke="none" /><path d="M8 5.2v3.2M8 10.8h.01" style={{ stroke: 'var(--dsw-chip-bg)' }} strokeWidth="1.7" /></svg>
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
 * Render a decluttered status indicator (dot + text; tinted pill only for needs-you and failed).
 * @param props - Status tag, caller-localized label, optional count, and class name.
 * @returns Status chip element.
 */
export function StatusChip({ status, label, count, className }: {
  status: StatusChipStatus
  label: string
  count?: number | undefined
  className?: string | undefined
}) {
  return (
    <span className={clsx(css.chip, className)} data-status={status}>
      <Glyph status={status} />
      <span className={css.label}>{label}</span>
      {count !== undefined && <span className={css.count}>{count}</span>}
    </span>
  )
}
