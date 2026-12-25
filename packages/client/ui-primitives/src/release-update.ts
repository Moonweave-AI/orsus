/** Pure helpers for release update status, shared by the sidebar update pill and the General settings version row. */

/** Updater phases during which another update action must wait. */
const BUSY_PHASES: ReadonlySet<string> = new Set(['checking', 'downloading', 'verifying', 'installing'])

/**
 * Whether the updater is working.
 * @param phase - reported updater phase.
 * @returns true while checking, downloading, verifying, or installing.
 */
export function isUpdateBusy(phase: string): boolean {
  return BUSY_PHASES.has(phase)
}

/**
 * Progress shown for an updater phase.
 * @param presentation - reported phase and download percentage.
 * @returns whole percent, 100 once the download is over, or undefined outside those phases.
 */
export function updateProgressPercent(
  presentation: { readonly phase: string; readonly percent?: number } | undefined,
): number | undefined {
  if (presentation === undefined) return undefined
  if (presentation.phase === 'verifying' || presentation.phase === 'installing') return 100
  if (presentation.phase !== 'downloading') return undefined
  return Math.min(100, Math.max(0, Math.round(presentation.percent ?? 0)))
}

/**
 * Whether a release URL may be rendered as a link or opened.
 * @param url - reported URL.
 * @returns true for a well-formed HTTP or HTTPS URL.
 */
export function isWebUrl(url: string | undefined): url is string {
  if (url === undefined || url === '') return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch (_error: unknown) {
    // A malformed URL is never offered as a link.
    return false
  }
}

/**
 * Day of publication.
 * @param raw - reported timestamp.
 * @returns `YYYY-MM-DD`, or undefined for a missing or unreadable timestamp.
 */
export function formatPublishedDate(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return undefined
  return parsed.toISOString().slice(0, 10)
}

/**
 * Download speed with a binary unit.
 * @param bytesPerSecond - reported rate.
 * @returns formatted rate, or undefined for a missing or non-positive rate.
 */
export function formatTransferSpeed(bytesPerSecond: number | undefined): string | undefined {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return undefined
  if (bytesPerSecond >= 1024 * 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024 * 1024)).toFixed(1)} GB/s`
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
  if (bytesPerSecond >= 1024) return `${String(Math.round(bytesPerSecond / 1024))} KB/s`
  return `${String(Math.round(bytesPerSecond))} B/s`
}

/** One accepted answer of the Host update status routes. */
export interface HostUpdateStatus {
  /** Reported release state. */
  readonly presentation: {
    readonly phase: 'idle' | 'available' | 'error'
    readonly version?: string
    readonly notes?: readonly string[]
    readonly publishedAt?: string
    readonly releaseUrl?: string
    readonly failure?: 'check'
  }
  /** Installed version the Host reports. */
  readonly currentVersion?: string
}

/**
 * Validate a Host update status response body.
 * @param raw - parsed JSON.
 * @returns the status, or undefined when the body names no known phase. Fields of the wrong type are left out.
 */
export function parseHostUpdateStatus(raw: unknown): HostUpdateStatus | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  if (record.phase !== 'idle' && record.phase !== 'available' && record.phase !== 'error') return undefined
  const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined
  const version = text(record.version)
  const publishedAt = text(record.publishedAt)
  const releaseUrl = text(record.releaseUrl)
  const currentVersion = text(record.currentVersion)
  const notes = Array.isArray(record.notes) ? record.notes.flatMap((entry: unknown) => text(entry) ?? []) : []
  return {
    presentation: {
      phase: record.phase,
      ...(version === undefined ? {} : { version }),
      ...(notes.length > 0 ? { notes } : {}),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(releaseUrl === undefined ? {} : { releaseUrl }),
      ...(record.phase === 'error' ? { failure: 'check' as const } : {}),
    },
    ...(currentVersion === undefined ? {} : { currentVersion }),
  }
}
