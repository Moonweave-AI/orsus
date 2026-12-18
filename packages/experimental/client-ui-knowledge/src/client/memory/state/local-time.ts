/** Local wall times used by memory history, summaries and point-in-time filters. */

/**
 * Format an instant for a datetime-local control using the offset at that instant.
 * @param iso - an absolute timestamp, or undefined when no cutoff is active.
 * @returns local time at minute precision, or an empty field for an absent or invalid date.
 */
export function toLocalDateTimeInput(iso: string | undefined): string {
  if (iso === undefined) return ''
  const instant = new Date(iso)
  if (!Number.isFinite(instant.getTime())) return ''
  const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

/**
 * Display a timestamp in the same time zone as the history picker.
 * @param iso - an absolute timestamp.
 * @returns the local date and time, retaining unrecognized text verbatim.
 */
export function formatDateTime(iso: string): string {
  const local = toLocalDateTimeInput(iso)
  return local === '' ? iso : local.replace('T', ' ')
}
