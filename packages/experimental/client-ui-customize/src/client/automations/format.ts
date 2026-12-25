/** Times as the Automations page writes them. */

function formatInZone(
  date: Date,
  lang: string | undefined,
  base: Intl.DateTimeFormatOptions,
  timeZone: string,
): string | undefined {
  try {
    return date.toLocaleString(lang, { ...base, timeZone })
  } catch (_rangeError) {
    // Untrusted stored rules may carry an unrecognized IANA zone; fall back to the reader's local zone.
    return undefined
  }
}

/**
 * A short date and time in the interface language and the rule's zone, naming the zone when it is not the reader's own.
 * @param stamp - Unix milliseconds.
 * @param timeZone - zone of the rule.
 * @returns the text.
 */
export function formatShortTime(stamp: number, timeZone?: string): string {
  const date = new Date(stamp)
  const lang = document.documentElement.lang || undefined
  const base: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
  if (timeZone !== undefined && timeZone !== '') {
    const zoned = formatInZone(date, lang, base, timeZone)
    if (zoned !== undefined) {
      return timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone ? zoned : `${zoned} (${timeZone})`
    }
  }
  return date.toLocaleString(lang, base)
}
