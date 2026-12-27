/**
 * Starts the agent runs members plan on the calendar when their time comes, and tells the planner about a run that
 * could not start or whose time passed while Orsus was not running.
 * @module @moonweaveai/orsus-experimental-workspace-work/planned-runs
 */

import { EntityId, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { DAY_MS } from './ids.ts'
import { ACCESS, type WorkDomain } from './kernel.ts'
import type { BlockRecord } from './schema.ts'

const MINUTE_MS = 60_000

/** One planned run whose time has come. */
export interface DueRun {
  readonly block: BlockRecord
  /** Local moment the occurrence was planned for, in epoch milliseconds. */
  readonly at: number
  /** `due` while the run may still start; `missed` once the late-start limit has passed. */
  readonly state: 'due' | 'missed'
}

/** A planned run the clock could not start. */
export interface PlannedRunFailure {
  readonly block: BlockRecord
  readonly at: number
  /** `missed` when Orsus was not running at the time; `failed` when the agent could not be started. */
  readonly reason: 'missed' | 'failed'
}

/** Timing limits of {@link startPlannedRuns}. */
export interface PlannedRunOptions {
  /** Seconds between two looks at the calendar. */
  readonly checkSeconds: number
  /** Minutes after its planned time during which a run still starts. */
  readonly lateStartMinutes: number
  /** Called once for each occurrence that did not start. */
  readonly onFailure: (failure: PlannedRunFailure) => Promise<void>
  /** Called with an error that affects no single run. */
  readonly report: (error: unknown) => void
}

/** Local moment of an hour on a stored calendar day. */
function momentOf(day: number, hour: number): number {
  const date = new Date(day * DAY_MS)
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, Math.round(hour * 60)).getTime()
}

/**
 * Whether an entry stands on a calendar day, following its repetition.
 * @param block - the calendar entry.
 * @param day - stored day number.
 * @returns true when an occurrence of the entry falls on `day`.
 */
export function blockFallsOn(block: Pick<BlockRecord, 'day' | 'repeat'>, day: number): boolean {
  if (block.day === day) return true
  if (block.repeat === undefined || day < block.day) return false
  if (block.repeat === 'weekly') return (day - block.day) % 7 === 0
  const weekday = new Date(day * DAY_MS).getUTCDay()
  return weekday >= 1 && weekday <= 5
}

/**
 * Planned runs of the last 24 hours that have not started.
 * @param blocks - every calendar entry of one Space.
 * @param now - current epoch milliseconds.
 * @param lateStartMinutes - minutes during which a run still starts after its planned time.
 * @returns the occurrences in order of their planned time.
 */
export function plannedRunsDue(blocks: readonly BlockRecord[], now: number, lateStartMinutes: number): readonly DueRun[] {
  const started = new Set(blocks.flatMap(block => block.plan === undefined ? [] : [`${block.plan}:${String(block.day)}`]))
  const local = new Date(now)
  const today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()) / DAY_MS
  const due: DueRun[] = []
  for (const block of blocks) {
    if (block.kind !== 'run' || block.run !== undefined || block.who === null) continue
    if (block.state !== undefined && block.state !== 'planned') continue
    for (const day of [today - 1, today]) {
      if (!blockFallsOn(block, day) || started.has(`${block.id}:${String(day)}`)) continue
      const at = momentOf(day, block.from)
      if (at > now || now - at > DAY_MS) continue
      due.push({ block, at, state: now - at <= lateStartMinutes * MINUTE_MS ? 'due' : 'missed' })
    }
  }
  return due.toSorted((left, right) => left.at - right.at)
}

function actorOf(workspace: WorkspaceDomainService, block: BlockRecord): WorkspaceActor | undefined {
  if (block.by === undefined) return undefined
  const human: WorkspaceActor = { kind: 'human', id: block.by, spaceId: block.spaceId }
  if (!workspace.listKinds().includes('person')) {
    return { ...human, agentAuthored: true, forMember: block.by }
  }
  const kind = workspace.get('person', EntityId(block.by), human)?.['kind']
  return kind === 'agent'
    ? { ...human, kind: 'agent', ...(block.forMember === undefined ? {} : { forMember: block.forMember }) }
    : { ...human, agentAuthored: true, forMember: block.by }
}

/**
 * Look at the calendar on a fixed interval and start each planned run through `startRun`, as the member who planned it.
 * One occurrence is tried once: a run that fails to start is reported and stays on the calendar for a manual start.
 * @param workspace - workspace domain service that performs `startRun`.
 * @param domain - open work storage domain.
 * @param clock - time source and timer.
 * @param options - interval, late-start limit, and failure handlers.
 * @returns a disposer that stops the clock and resolves after the current look has finished.
 */
export function startPlannedRuns(
  workspace: WorkspaceDomainService, domain: WorkDomain, clock: Clock, options: PlannedRunOptions,
): () => Promise<void> {
  const handled = new Set<string>()
  let closed = false
  let current: Promise<void> | undefined
  const look = async (): Promise<void> => {
    const now = clock.now().getTime()
    const bySpace = Map.groupBy(ACCESS.block.values(domain), block => block.spaceId)
    for (const blocks of bySpace.values()) {
      for (const { block, at, state } of plannedRunsDue(blocks, now, options.lateStartMinutes)) {
        const key = `${block.spaceId}:${block.id}:${String(at)}`
        if (closed) return
        if (handled.has(key)) continue
        handled.add(key)
        const actor = actorOf(workspace, block)
        if (state === 'missed') await options.onFailure({ block, at, reason: 'missed' })
        else if (actor === undefined || !(await workspace.act('startRun', { block: block.id }, actor)).ok) {
          await options.onFailure({ block, at, reason: 'failed' })
        }
      }
    }
  }
  const tick = (): void => {
    if (closed || current !== undefined) return
    current = look().catch(options.report).finally(() => { current = undefined })
  }
  const timer = clock.setInterval(tick, options.checkSeconds * 1000)
  return async () => {
    closed = true
    clock.clearInterval(timer)
    await current
  }
}
