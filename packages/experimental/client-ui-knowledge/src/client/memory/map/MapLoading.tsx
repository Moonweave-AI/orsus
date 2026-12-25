/** The memory map while its first data loads: the frame of the map with quiet circles, so that nothing jumps when the map appears. */
import type { ReactElement } from 'react'
import css from './MemoryMap.module.css'

const CIRCLES = [
  [300, 190, 26], [170, 110, 18], [430, 100, 20], [120, 230, 16], [240, 310, 20],
  [420, 270, 22], [540, 190, 16], [560, 320, 18], [340, 60, 14],
] as const
const LINES = [[0, 1], [0, 2], [0, 4], [0, 5], [1, 3], [2, 6], [5, 7], [2, 8]] as const

/**
 * Render the waiting state of the map.
 * @param props - name read out while loading.
 * @returns the frame with placeholder circles.
 */
export function MapLoading({ label }: { readonly label: string }): ReactElement {
  return (
    <div className={css.map} role="status" aria-label={label} data-map-loading="">
      <div className={css.bar} aria-hidden="true"><span className={css.waitKinds} /></div>
      <div className={css.stage}>
        <svg className={css.wait} viewBox="60 20 560 340" aria-hidden="true">
          {LINES.map(([a, b]) => (
            <line key={`${a} ${b}`} x1={CIRCLES[a][0]} y1={CIRCLES[a][1]} x2={CIRCLES[b][0]} y2={CIRCLES[b][1]} />
          ))}
          {CIRCLES.map(([x, y, radius]) => <circle key={`${x} ${y}`} cx={x} cy={y} r={radius} />)}
        </svg>
      </div>
    </div>
  )
}
