/** Skeleton and SkeletonRows: sunken blocks with a calm 1.4s sheen. */
import type { CSSProperties } from 'react'
import { cx } from './cx.ts'
import { useDsLabels } from './labels.tsx'
import css from './Skeleton.module.css'

/** One placeholder block. */
export function Skeleton({ width = '100%', height = 12, radius, circle = false, className }: {
  width?: number | string
  height?: number | string
  radius?: number | string
  circle?: boolean
  className?: string
}) {
  const style = { width, height, borderRadius: circle ? '50%' : radius } as CSSProperties
  return <span className={cx(css.block, className)} style={style} aria-hidden="true" />
}

/**
 * Placeholder list rows inside a polite busy region.
 * @param props.rows - number of rows (default 4).
 * @param props.avatar - show a leading 28px circle.
 */
export function SkeletonRows({ rows = 4, avatar = false, label, className }: { rows?: number; avatar?: boolean; label?: string; className?: string }) {
  const labels = useDsLabels()
  return (
    <div className={cx(css.rows, className)} role="status" aria-busy="true" aria-label={label ?? labels.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <div className={css.row} key={i}>
          {avatar && <Skeleton width={28} height={28} circle />}
          <div className={css.lines}>
            <Skeleton width={`${62 - (i % 3) * 12}%`} height={12} />
            <Skeleton width={`${38 + (i % 2) * 14}%`} height={10} />
          </div>
        </div>
      ))}
    </div>
  )
}
