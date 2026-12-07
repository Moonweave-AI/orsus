/**
 * Brief routine: once a day per human, at the human's configured local time, posts one `brief` item that
 * lists everything the interruption gate held back.
 * @module @moonweaveai/cantilune-experimental-duty/interruption-brief
 */

import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import type { PrincipalId, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { InterruptionGate } from './interruption-gate.ts'
import { InterruptionError } from './interruption-errors.ts'
import { localTime, localTimePassed, nextLocalOccurrence, type InterruptionConfig } from './interruption-score.ts'
import type { DigestEntry, InterruptionItem, InterruptionPost } from './interruption-types.ts'

/**
 * Render the brief for a human.
 * @param human - recipient.
 * @param author - resident the brief is attributed to.
 * @param day - local day of the brief.
 * @param entries - held entries, best first.
 * @param config - list and excerpt limits.
 * @returns the `brief` item; `basis.trigger` names the human and day.
 */
export function renderBrief(
  human: PrincipalId,
  author: ResidentId,
  day: string,
  entries: readonly DigestEntry[],
  config: Pick<InterruptionConfig, 'briefMaxEntries' | 'briefExcerptChars'>,
): InterruptionItem {
  const lines = entries.slice(0, config.briefMaxEntries).map((entry) => {
    const excerpt = entry.body.replace(/\s+/g, ' ').trim().slice(0, config.briefExcerptChars)
    return `- ${entry.title} (${entry.kind} from ${entry.resident}, score ${entry.score.toFixed(2)})${excerpt === '' ? '' : `: ${excerpt}`}`
  })
  const omitted = entries.length - lines.length
  if (omitted > 0) lines.push(`- and ${omitted} more held items`)
  return {
    kind: 'brief',
    to: [human],
    from: { kind: 'agent', resident: author },
    title: `Brief for ${day}: ${entries.length} held ${entries.length === 1 ? 'item' : 'items'}`,
    body: lines.join('\n'),
    basis: { trigger: `brief:${human}:${day}` },
    section: 'brief',
  }
}

/** Dependencies of {@link createBriefRoutine}. */
export interface BriefRoutineOptions {
  readonly clock: Clock
  readonly gate: InterruptionGate
  readonly config: Pick<InterruptionConfig, 'briefMaxEntries' | 'briefExcerptChars'>
  /** Delivers the brief; throws when the inbox refuses it. */
  readonly post: InterruptionPost
  /**
   * Humans that receive briefs; read on `start` and `sync`.
   * @returns the current recipients.
   */
  humans(): readonly PrincipalId[]
  /**
   * Resident that authors a human's brief.
   * @param human - recipient.
   * @returns the resident, or `undefined` when none is configured.
   */
  author(human: PrincipalId): ResidentId | undefined
  /**
   * Report a brief that could not be posted. The held entries stay buffered for the next brief and the
   * schedule continues. A throw from this sink is swallowed.
   * @param human - affected recipient.
   * @param error - settings, author, or inbox failure.
   */
  onError(human: PrincipalId, error: unknown): void
}

/** Running brief routine. */
export interface BriefRoutine {
  /**
   * Post the human's brief now, even outside their brief time.
   * @param human - recipient.
   * @returns the number of entries listed; 0 when nothing was held (no item is posted) or a brief for this human is already running.
   * @throws InterruptionError `INTERRUPTION_NO_AUTHOR` when no resident authors the brief, and any settings or post failure.
   * A due learning step is applied before posting. On failure the entries stay buffered; a step that already committed stays applied.
   */
  runNow(human: PrincipalId): Promise<number>
  /** Start schedules for humans that have none. */
  sync(): void
  /**
   * Start the schedules. Cancels timers left by an earlier start before arming this generation.
   * A human whose brief time has passed today without a brief receives it at once.
   */
  start(): void
  /** Cancel every schedule; an in-flight brief finishes. */
  stop(): void
}

/**
 * Create the brief routine. Briefs go out at most once per local day per human; a crash between the post
 * and the bookkeeping repeats that day's brief but never loses an entry.
 * @param options - clock, gate, limits, post, recipients, author, and error sink.
 * @returns the routine; it does nothing until `start`.
 */
export function createBriefRoutine(options: BriefRoutineOptions): BriefRoutine {
  const { clock, gate } = options
  const timers = new Map<PrincipalId, TimerHandle>()
  const running = new Set<PrincipalId>()
  let generation = 0
  let active = false

  async function runNow(human: PrincipalId): Promise<number> {
    if (running.has(human)) return 0
    running.add(human)
    try {
      await gate.learn(human)
      const settings = gate.settingsOf(human)
      const day = localTime(clock.now().getTime(), settings.timeZone).day
      const entries = gate.pending(human)
      if (entries.length > 0) {
        const author = options.author(human)
        if (author === undefined) throw new InterruptionError(`no resident authors the brief of ${human}`, 'INTERRUPTION_NO_AUTHOR')
        await options.post(renderBrief(human, author, day, entries, options.config))
      }
      await gate.completeBrief(human, entries.map(entry => entry.id), day)
      return entries.length
    } finally {
      running.delete(human)
    }
  }

  function report(human: PrincipalId, error: unknown): void {
    try {
      options.onError(human, error)
    } catch (sinkError) {
      // The error sink failed; no further channel exists and the schedule must continue.
      void sinkError
    }
  }

  /** Arm the next brief; with `catchUp`, a brief time that passed today without a brief fires at once. */
  function arm(human: PrincipalId, run: number, catchUp: boolean): void {
    try {
      const now = clock.now().getTime()
      const { timeZone, digestTime } = gate.settingsOf(human)
      const missed = catchUp && gate.stateOf(human).lastBriefDay !== localTime(now, timeZone).day
        && localTimePassed(now, timeZone, digestTime)
      const at = missed ? now : nextLocalOccurrence(now, timeZone, digestTime)
      timers.set(human, clock.setTimeout(async () => {
        timers.delete(human)
        try {
          await runNow(human)
        } catch (error) {
          report(human, error)
        }
        if (run === generation) arm(human, run, false)
      }, at - now))
    } catch (error) {
      report(human, error)
    }
  }

  function sync(): void {
    if (!active) return
    for (const human of options.humans()) if (!timers.has(human) && !running.has(human)) arm(human, generation, true)
  }

  return {
    runNow,
    sync,
    start() {
      active = true
      generation += 1
      for (const handle of timers.values()) clock.clearTimeout(handle)
      timers.clear()
      sync()
    },
    stop() {
      active = false
      generation += 1
      for (const handle of timers.values()) clock.clearTimeout(handle)
      timers.clear()
    },
  }
}
