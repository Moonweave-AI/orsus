/** Short elapsed-time labels for workers. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from '../locales.ts'

/**
 * Format how long a worker has been running.
 * @param ms - elapsed milliseconds.
 * @param t - the `subagent` translator.
 * @returns seconds, or minutes and seconds.
 */
export function formatElapsed(ms: number, t: TranslateNS<typeof NS>): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return t('duration.seconds', { seconds: String(seconds) })
  if (seconds < 3600) return t('duration.minutes', { minutes: String(Math.floor(seconds / 60)), seconds: String(seconds % 60) })
  return t('duration.hours', { hours: String(Math.floor(seconds / 3600)), minutes: String(Math.floor(seconds / 60) % 60), seconds: String(seconds % 60) })
}
