/** Stepper (horizontal / vertical) and Timeline (vertical event rail). */
import type { ReactNode } from 'react'
import { cx } from './cx.ts'
import { IconCheck, IconClose } from './icons.tsx'
import css from './Flow.module.css'

/** One Stepper step. */
export interface Step { id: string; label: string; description?: string }

/**
 * Steps with done / current / pending states (`current` is the zero-based active index).
 * The active step carries aria-current="step".
 */
export function Stepper({ steps, current, orientation = 'horizontal', className }: { steps: readonly Step[]; current: number; orientation?: 'horizontal' | 'vertical'; className?: string }) {
  return (
    <ol className={cx(css.stepper, orientation === 'vertical' && css.vertical, className)}>
      {steps.map((s, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'pending'
        return (
          <li key={s.id} className={css.step} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className={css.node}>{state === 'done' ? <IconCheck size={12} /> : <span className={css.num}>{i + 1}</span>}</span>
            <span className={css.stepText}>
              <span className={css.stepLabel}>{s.label}</span>
              {s.description !== undefined && <span className={css.stepDesc}>{s.description}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** One Timeline event. `status` styles the node: done filled, current ringed, pending dashed, failed danger. */
export interface TimelineItem { id: string; title: ReactNode; meta?: ReactNode; body?: ReactNode; status?: 'done' | 'current' | 'pending' | 'failed'; icon?: ReactNode }

/** Vertical timeline with a connector rail between nodes. */
export function Timeline({ items, className }: { items: readonly TimelineItem[]; className?: string }) {
  return (
    <ol className={cx(css.timeline, className)}>
      {items.map(item => {
        const status = item.status ?? 'done'
        return (
          <li key={item.id} className={css.event} data-status={status}>
            <span className={css.dot} aria-hidden="true">
              {item.icon ?? (status === 'done' ? <IconCheck size={10} /> : status === 'failed' ? <IconClose size={10} /> : null)}
            </span>
            <div className={css.eventBody}>
              <div className={css.eventHead}><span className={css.eventTitle}>{item.title}</span>{item.meta !== undefined && <span className={css.eventMeta}>{item.meta}</span>}</div>
              {item.body !== undefined && <div className={css.eventText}>{item.body}</div>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
