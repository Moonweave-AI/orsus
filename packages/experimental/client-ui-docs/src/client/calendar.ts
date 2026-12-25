/** Calendar arithmetic on local days, which are 23 or 25 hours long on the days the clock changes. */

/**
 * Move a local time by whole calendar days.
 * @param ms - epoch milliseconds.
 * @param days - days to add; negative moves back.
 * @returns the same wall-clock time on the resulting local day, in epoch milliseconds.
 */
export function addDays(ms: number, days: number): number {
  const date = new Date(ms)
  date.setDate(date.getDate() + days)
  return date.getTime()
}
