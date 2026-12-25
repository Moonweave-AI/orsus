/** A figure in an answer that counts up once when it appears. */
import { useEffect, useState } from 'react'

const COUNT_MS = 420

/** Without a motion query, or when the reader asks for less motion, figures appear at once. */
function still(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Count the first number of a written figure up from zero.
 * @param value - the figure as written; grouping and decimals are kept.
 * @returns the text to show now.
 */
export function useCountUp(value: string): string {
  const [progress, setProgress] = useState(() => still() ? 1 : 0)
  const [first] = useState(progress)
  useEffect(() => {
    if (first === 1) return
    let frame = 0
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      const done = Math.min(1, (now - start) / COUNT_MS)
      setProgress(1 - (1 - done) ** 3)
      if (done < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(frame) }
  }, [first])
  if (progress === 1) return value
  return value.replace(/\d[\d,]*(\.\d+)?/, (digits, decimals: string | undefined) => {
    const places = decimals === undefined ? 0 : decimals.length - 1
    return (Number(digits.replaceAll(',', '')) * progress).toLocaleString('en-US', {
      minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: digits.includes(','),
    })
  })
}
