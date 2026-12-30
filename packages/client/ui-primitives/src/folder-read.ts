/**
 * Text helpers shared by the surfaces that list folders: the name shown for a
 * folder path and the time shown for a kept listing.
 *
 * @module @moonweaveai/orsus-client-ui-primitives/folder-read
 */

/**
 * Take the readable folder name from an absolute path across POSIX and Windows.
 * @param trimmed - absolute directory path with surrounding space already removed.
 * @returns final folder name, or the root spelling (`/` or `C:\\`).
 */
export function folderNameOfTrimmed(trimmed: string): string {
  if (/^[A-Za-z]:[/\\]*$/u.test(trimmed)) return `${trimmed.charAt(0).toUpperCase()}:\\`
  if (/^\\\\[^\\]+\\[^\\]+\\*$/u.test(trimmed)) return trimmed.replace(/\\+$/u, '')
  if (/^\/+$/u.test(trimmed)) return '/'
  const cleaned = trimmed.replace(/[/\\]+$/u, '')
  const parts = cleaned.split(/[/\\]/u)
  return parts.at(-1) || cleaned
}

/**
 * Format when a listing was read, in the browser's language: the time alone for today, else the day and time.
 * @param fetchedAt - finite epoch milliseconds of the read.
 * @returns localized time text.
 */
export function formatReadTime(fetchedAt: number): string {
  const date = new Date(fetchedAt)
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}
