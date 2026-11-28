/** Skeleton and SkeletonRows: sunken blocks with a calm sheen. */
import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import clsx from 'clsx'
import css from './Skeleton.module.css'

/** Time a load must exceed before a placeholder is painted, so fast loads never flash one. */
export const SKELETON_DELAY_MS = 300

/**
 * Report whether a delay has elapsed since mount.
 * @param delayMs - Milliseconds to wait; 0 or less is visible on the first render.
 * @returns false until the delay elapses, then true.
 */
function useElapsed(delayMs: number): boolean {
  const [elapsed, setElapsed] = useState(delayMs <= 0)
  useEffect(() => {
    if (delayMs <= 0) return
    const timer = setTimeout(() => { setElapsed(true) }, delayMs)
    return () => { clearTimeout(timer) }
  }, [delayMs])
  return elapsed
}

/**
 * Render one placeholder skeleton block. The block occupies its final size from the first
 * render but stays unpainted until `delayMs` has elapsed, so layout never shifts.
 * @param props - Dimensions, optional radius/circle flag, paint delay, and class name.
 * @returns Placeholder block element.
 */
export function Skeleton({ width = '100%', height = 12, radius, circle = false, delayMs = SKELETON_DELAY_MS, className }: {
  width?: number | string
  height?: number | string
  radius?: number | string
  circle?: boolean
  delayMs?: number
  className?: string
}) {
  const shown = useElapsed(delayMs)
  const style = { width, height, borderRadius: circle ? '50%' : radius } as CSSProperties
  return <span className={clsx(css.block, !shown && css.pending, className)} style={style} aria-hidden="true" />
}

/**
 * Render placeholder list rows inside a polite busy region.
 * @param props - Row count, avatar toggle, caller-localized loading label, paint delay, and class name.
 * @returns Busy skeleton list container.
 */
export function SkeletonRows({ rows = 4, avatar = false, label, delayMs = SKELETON_DELAY_MS, className }: {
  rows?: number
  avatar?: boolean
  label: string
  delayMs?: number
  className?: string
}) {
  return (
    <div className={clsx(css.rows, className)} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div className={css.row} key={i}>
          {avatar && <Skeleton width={28} height={28} circle delayMs={delayMs} />}
          <div className={css.lines}>
            <Skeleton width={`${62 - (i % 3) * 12}%`} height={12} delayMs={delayMs} />
            <Skeleton width={`${38 + (i % 2) * 14}%`} height={10} delayMs={delayMs} />
          </div>
        </div>
      ))}
    </div>
  )
}
