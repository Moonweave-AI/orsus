/** Lab Skeleton and SkeletonRows: shimmer placeholders that stay hidden for fast loads. */
import { useEffect, useState } from 'react'
import css from './lab.module.css'

/**
 * Render one shimmer block. It occupies its final size at once but paints only after `delay` ms.
 * @param props.w - width in px or any CSS length.
 * @param props.h - height in px.
 * @param props.r - corner radius in px.
 * @param props.delay - milliseconds before the block paints; 0 paints at once.
 * @returns the block element.
 */
export function Skeleton({ w = '100%', h = 12, r, delay = 300 }: { w?: number | string; h?: number; r?: number; delay?: number }) {
  const [on, setOn] = useState(delay === 0)
  useEffect(() => {
    if (delay === 0) return
    const id = setTimeout(() => { setOn(true) }, delay)
    return () => { clearTimeout(id) }
  }, [delay])
  return <div className={css.sk} aria-hidden="true" style={{ width: w, height: h, borderRadius: r, visibility: on ? 'visible' : 'hidden' }} />
}

/**
 * Render placeholder list rows, each an avatar block and two text lines.
 * @param props.n - number of rows.
 * @param props.avatar - avatar block edge in px.
 * @param props.delay - paint delay of each block in ms.
 * @param props.label - caller-localized accessible name of the loading region.
 * @returns the loading region.
 */
export function SkeletonRows({ n = 3, avatar = 24, delay, label }: { n?: number; avatar?: number; delay?: number; label: string }) {
  return (
    <div className={css.skRows} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className={css.skRow}>
          <Skeleton w={avatar} h={avatar} r={8} {...(delay === undefined ? {} : { delay })} />
          <div className={css.skLines}>
            <Skeleton h={12} w={`${72 - i * 10}%`} {...(delay === undefined ? {} : { delay })} />
            <Skeleton h={10} w="40%" {...(delay === undefined ? {} : { delay })} />
          </div>
        </div>
      ))}
    </div>
  )
}
