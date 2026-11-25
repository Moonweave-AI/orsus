/** Skeleton and SkeletonRows: sunken blocks with a calm sheen. */
import type { CSSProperties } from 'react'
import clsx from 'clsx'
import css from './Skeleton.module.css'

/**
 * Render one placeholder skeleton block.
 * @param props - Dimensions, optional radius/circle flag, and class name.
 * @returns Placeholder block element.
 */
export function Skeleton({ width = '100%', height = 12, radius, circle = false, className }: {
  width?: number | string
  height?: number | string
  radius?: number | string
  circle?: boolean
  className?: string
}) {
  const style = { width, height, borderRadius: circle ? '50%' : radius } as CSSProperties
  return <span className={clsx(css.block, className)} style={style} aria-hidden="true" />
}

/**
 * Render placeholder list rows inside a polite busy region.
 * @param props - Row count, avatar toggle, caller-localized loading label, and class name.
 * @returns Busy skeleton list container.
 */
export function SkeletonRows({ rows = 4, avatar = false, label, className }: {
  rows?: number
  avatar?: boolean
  label: string
  className?: string
}) {
  return (
    <div className={clsx(css.rows, className)} role="status" aria-busy="true" aria-label={label}>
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
