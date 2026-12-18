/**
 * Privacy-safe trace of screen bar and overlay window levels, visibility, and focus.
 * Off unless `ORSUS_SCREEN_WINDOW_TRACE=1` is set at launch; entries never contain titles, URLs, or text.
 */

import type { ScreenOverlayBounds, ScreenState } from './host-protocol.ts'

/** Launch environment variable that enables {@link ScreenWindowTrace}. */
export const SCREEN_WINDOW_TRACE_ENV = 'ORSUS_SCREEN_WINDOW_TRACE'

/** Maximum number of entries retained by the process-wide trace. */
export const SCREEN_WINDOW_TRACE_CAPACITY = 200

/** One traced window transition. */
export interface ScreenWindowTraceEntry {
  /** Epoch milliseconds when the transition was recorded. */
  readonly at: number
  /** Which Orsus window changed. */
  readonly role: 'bar' | 'overlay'
  /** Transition name such as `show`, `hide`, `level`, `focus`. */
  readonly event: string
  /** Level in effect after the transition (`normal` means not always-on-top). */
  readonly level: string
  readonly visible: boolean
  readonly focused: boolean | undefined
  readonly focusable: boolean | undefined
  readonly bounds: ScreenOverlayBounds | undefined
  /** Session state kind only; never state contents. */
  readonly stateKind: ScreenState['kind']
}

/** Options for {@link ScreenWindowTrace}. */
export interface ScreenWindowTraceOptions {
  readonly enabled: boolean
  /** Ring buffer size; defaults to {@link SCREEN_WINDOW_TRACE_CAPACITY}. */
  readonly capacity?: number
  /** Optional sink for each entry, such as a console logger. */
  readonly sink?: (entry: ScreenWindowTraceEntry) => void
}

/** Bounded ring buffer of window transitions; records nothing when disabled. */
export class ScreenWindowTrace {
  private readonly capacity: number
  private readonly sink: ((entry: ScreenWindowTraceEntry) => void) | undefined
  private readonly buffer: ScreenWindowTraceEntry[] = []
  /** Whether entries are recorded. */
  readonly enabled: boolean

  /** @param options - Enablement, capacity, and sink. */
  constructor(options: ScreenWindowTraceOptions) {
    const capacity = options.capacity ?? SCREEN_WINDOW_TRACE_CAPACITY
    if (!Number.isInteger(capacity) || capacity <= 0) throw new Error('screen window trace: capacity must be a positive integer')
    this.enabled = options.enabled
    this.capacity = capacity
    this.sink = options.sink
  }

  /**
   * Append one entry, evicting the oldest when full.
   * @param entry - Transition to record; ignored when tracing is disabled.
   */
  record(entry: ScreenWindowTraceEntry): void {
    if (!this.enabled) return
    this.buffer.push(entry)
    if (this.buffer.length > this.capacity) this.buffer.shift()
    this.sink?.(entry)
  }

  /** @returns Retained entries, oldest first. */
  entries(): readonly ScreenWindowTraceEntry[] { return [...this.buffer] }
}

/**
 * Create the process trace from the launch environment.
 * @param env - Environment to read; defaults to `process.env`.
 * @returns Trace that logs each entry as one `[orsus-window-trace]` JSON line when enabled.
 */
export function createScreenWindowTraceFromEnv(env: NodeJS.ProcessEnv = process.env): ScreenWindowTrace {
  return new ScreenWindowTrace({
    enabled: env[SCREEN_WINDOW_TRACE_ENV] === '1',
    sink: (entry) => { console.info(`[orsus-window-trace] ${JSON.stringify(entry)}`) },
  })
}

/** Process-wide trace used by windows that are not given one explicitly. */
export const screenWindowTrace: ScreenWindowTrace = createScreenWindowTraceFromEnv()
