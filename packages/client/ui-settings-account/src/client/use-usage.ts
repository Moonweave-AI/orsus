/** The local usage report of an account surface, filled in while the Host still reads older Sessions. */

import { useEffect, useState } from 'react'
import type { UsageReport } from './usage-view.ts'

/** What {@link useUsage} knows about the report. */
export interface Usage {
  /** The newest report; null until there is something to show. */
  readonly report: UsageReport | null
  /** Whether older Sessions are still being added to {@link report}. */
  readonly reading: boolean
  /** Whether the last request failed. */
  readonly failed: boolean
  /** Start over after a failure. */
  readonly retry: () => void
}

const isEmpty = (report: UsageReport): boolean => report.points.length === 0 && report.messages.length === 0

/**
 * Load the usage report and ask again while the Host reports missing Sessions.
 * @param loadUsage - one report request.
 * @returns the report as far as it is known.
 */
export function useUsage(loadUsage: () => Promise<UsageReport>): Usage {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [reading, setReading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    const load = async (): Promise<void> => {
      let missing = Infinity
      for (;;) {
        const next = await loadUsage()
        if (!current) return
        const pending = next.pending ?? 0
        // A Host that makes no progress is not asked forever.
        const more = pending > 0 && pending < missing
        if (!more || !isEmpty(next)) setReport(next)
        setReading(more)
        if (!more) return
        missing = pending
      }
    }
    setFailed(false)
    load().catch(() => {
      if (!current) return
      setReading(false)
      setFailed(true)
    })
    return () => { current = false }
  }, [loadUsage, attempt])
  return { report, reading, failed, retry: () => { setReport(null); setAttempt(value => value + 1) } }
}
