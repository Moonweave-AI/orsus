/** Local usage totals folded from session logs for the account usage page. */
import type { SessionEvent, SessionHeader } from '@moonweaveai/orsus-session'
import type SessionQuery from '@moonweaveai/orsus-session-query'
import { foldSessionTitle } from '@moonweaveai/orsus-session-title'
import { formatReadableSessionTitle } from './readable-names.ts'
import type { UsageCall, UsageMessage, UsagePoint, UsageReport } from './types.ts'

/** Optional visibility filter and readable title resolver for {@link collectUsage}. */
export interface CollectUsageOptions {
  /** Authorization filter checked before reading each session log. */
  readonly visible?: (sessionId: string) => Promise<boolean>
  /** Fallback readable title resolver used when the log holds no human-readable title. */
  readonly resolveTitle?: (
    sessionId: string,
    header: SessionHeader,
    events: readonly SessionEvent[],
  ) => Promise<string | undefined> | string | undefined
  /** Stored log revision per Session id. A Session that is live or absent here is read on every call. */
  readonly revisions?: ReadonlyMap<string, string>
  /** Folded Sessions kept across calls; one whose revision is unchanged is not read again. */
  readonly folded?: Map<string, FoldedSession>
  /**
   * Milliseconds after which stored Sessions not in {@link folded} are left for the next call and counted as `pending`.
   * Each call still reads at least one of them. Without it every Session is read.
   */
  readonly budgetMs?: number
}

/** What one Session log contributes to a report, valid while the log keeps this revision. */
export interface FoldedSession {
  readonly revision: string
  /** Start of the window the fold used; a later window keeps a subset of these rows. */
  readonly earliest: number
  readonly points: readonly UsagePoint[]
  readonly calls: readonly UsageCall[]
  readonly messages: readonly UsageMessage[]
  readonly longestTaskMs: number
  readonly days: ReadonlyMap<number, number>
}

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const MAX_SESSIONS = 60

/**
 * Create a report with no recorded activity.
 * @returns an empty report.
 */
export function emptyUsageReport(): UsageReport {
  return { points: [], calls: [], messages: [], longestTaskMs: 0, days: [] }
}

/**
 * Fold one session log into a report.
 * @param sessionId - session that owns the events.
 * @param title - human-readable display title, or `undefined` when unavailable.
 * @param events - raw log in ascending order.
 * @param into - report being accumulated.
 * @param earliest - events before this time are ignored.
 * @param parentId - parent session for a subagent child; empty otherwise.
 * @returns longest observed turn duration and daily token totals.
 */
export function foldUsage(sessionId: string, title: string | undefined, events: readonly SessionEvent[], into: {
  points: UsagePoint[]
  calls: UsageCall[]
  messages: UsageMessage[]
}, earliest: number, parentId: string): { longestTaskMs: number; days: Map<number, number> } {
  const readableTitle = formatReadableSessionTitle(title)
  let tools: string[] = []
  let turnStart: number | undefined
  let turnEnd: number | undefined
  let longestTaskMs = 0
  const days = new Map<number, number>()
  const closeTurn = (): void => {
    if (turnStart !== undefined && turnEnd !== undefined && turnEnd > turnStart) {
      longestTaskMs = Math.max(longestTaskMs, turnEnd - turnStart)
    }
    turnStart = undefined
    turnEnd = undefined
  }
  for (const event of events) {
    if (event.type === 'user/message') {
      closeTurn()
      turnStart = event.time
      turnEnd = event.time
    } else if (turnStart !== undefined && (event.type === 'tool/call' || event.type === 'assistant/message')) {
      turnEnd = event.time
    }
    if (event.type === 'assistant/message') {
      const usage = event.data.usage
      const output = finite(usage?.outputTokens)
      const reasoning = finite(usage?.reasoningTokens)
      const cacheRead = finite(usage?.cacheReadTokens)
      const cacheMiss = finite(usage?.inputTokens)
      const day = new Date(event.time)
      const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
      days.set(dayStart, (days.get(dayStart) ?? 0) + output + reasoning + cacheRead + cacheMiss)
      if (event.time >= earliest) {
        const skill = tools.some(name => name === 'skill')
        const plugin = tools.some(name => name !== 'skill')
        const purpose = skill ? 'skill' : plugin ? 'plugin' : 'output'
        into.points.push({
          time: event.time, sessionId, parentId,
          ...(readableTitle === '' ? {} : { title: readableTitle }),
          model: event.data.message.source.model,
          output: purpose === 'output' ? output : 0,
          plugin: purpose === 'plugin' ? output : 0,
          skill: purpose === 'skill' ? output : 0,
          reasoning, cacheRead, cacheMiss,
        })
        into.messages.push({
          time: event.time, model: event.data.message.source.model,
          cache: cacheRead > 0 ? 'hit' : 'miss', role: 'assistant',
        })
      }
      tools = []
      continue
    }
    if (event.time < earliest) continue
    if (event.type === 'tool/call') {
      const kind = event.data.name === 'skill' ? 'skill' : 'plugin'
      tools.push(event.data.name)
      into.calls.push({ time: event.time, name: event.data.name, kind })
      continue
    }
    if (event.type === 'user/message') {
      into.messages.push({ time: event.time, model: '', cache: 'miss', role: 'user' })
    }
  }
  closeTurn()
  return { longestTaskMs, days }
}

const GENERIC_RESIDENT_TITLES = new Set(['智能体会话', 'agent session', 'resident session'])

function normalizeUsageTitle(candidate: string | undefined): string {
  const readable = formatReadableSessionTitle(candidate)
  if (readable === '') return ''
  return GENERIC_RESIDENT_TITLES.has(readable.toLowerCase()) ? '' : readable
}

/**
 * Read recent sessions and fold their usage.
 * @param query - live-preferred session corpus.
 * @param now - window end, Unix milliseconds.
 * @param signal - cancellation for the listing and each read.
 * @param visibleOrOptions - optional authorization check or {@link CollectUsageOptions}.
 * @returns points, tool calls, and messages from the last 30 days, and how many Sessions are still missing.
 */
export async function collectUsage(
  query: Pick<SessionQuery, 'listSessions' | 'readSession'>,
  now: number,
  signal: AbortSignal,
  visibleOrOptions?: ((sessionId: string) => Promise<boolean>) | CollectUsageOptions,
): Promise<UsageReport> {
  const options: CollectUsageOptions = typeof visibleOrOptions === 'function'
    ? { visible: visibleOrOptions }
    : visibleOrOptions ?? {}
  const earliest = now - WINDOW_MS
  const listed = await query.listSessions(signal)
  const sessions = listed
    .filter(record => record.formatStatus !== 'migration-required')
    .sort((left, right) => right.header.createdAt - left.header.createdAt)
    .slice(0, MAX_SESSIONS)
  const points: UsagePoint[] = []
  const calls: UsageCall[] = []
  const messages: UsageMessage[] = []
  const days = new Map<number, number>()
  let longestTaskMs = 0
  let pending = 0
  let kept = 0
  const until = options.budgetMs === undefined ? Infinity : performance.now() + options.budgetMs
  for (const record of sessions) {
    signal.throwIfAborted()
    const sessionId = record.header.id
    if (options.visible !== undefined && !await options.visible(sessionId)) continue
    // A live log can be ahead of its stored revision.
    const revision = record.live ? undefined : options.revisions?.get(sessionId)
    const known = revision === undefined ? undefined : options.folded?.get(sessionId)
    let session = known !== undefined && known.revision === revision && known.earliest <= earliest ? known : undefined
    if (session === undefined) {
      if (revision !== undefined && kept > 0 && performance.now() >= until) {
        pending += 1
        continue
      }
      const read = await readUsage(query, record.header, earliest, signal, options.resolveTitle)
      if (read === undefined) continue
      session = { revision: revision ?? '', ...read }
      if (revision !== undefined && options.folded !== undefined) {
        options.folded.set(sessionId, session)
        kept += 1
      }
    }
    points.push(...session.points.filter(point => point.time >= earliest))
    calls.push(...session.calls.filter(call => call.time >= earliest))
    messages.push(...session.messages.filter(message => message.time >= earliest))
    longestTaskMs = Math.max(longestTaskMs, session.longestTaskMs)
    for (const [time, tokens] of session.days) days.set(time, (days.get(time) ?? 0) + tokens)
  }
  if (options.folded !== undefined) {
    const current = new Set<string>(sessions.map(record => record.header.id))
    for (const sessionId of options.folded.keys()) if (!current.has(sessionId)) options.folded.delete(sessionId)
  }
  return {
    points, calls, messages, longestTaskMs,
    days: [...days].map(([time, tokens]) => ({ time, tokens })).sort((left, right) => left.time - right.time),
    ...(pending === 0 ? {} : { pending }),
  }
}

/** Read one Session log once and fold it with its display title; `undefined` when it cannot be read. */
async function readUsage(
  query: Pick<SessionQuery, 'readSession'>,
  header: SessionHeader,
  earliest: number,
  signal: AbortSignal,
  resolveTitle: CollectUsageOptions['resolveTitle'],
): Promise<Omit<FoldedSession, 'revision'> | undefined> {
  const sessionId = header.id
  let snapshot: Awaited<ReturnType<SessionQuery['readSession']>>
  try { snapshot = await query.readSession(sessionId) }
  catch (error) {
    if (signal.aborted) throw error
    return undefined
  }
  const isResidentThread = sessionId.startsWith('resident-')
  const resolve = async (): Promise<string> => {
    if (resolveTitle === undefined) return ''
    try { return normalizeUsageTitle(await resolveTitle(sessionId, header, snapshot.events)) }
    catch (error) {
      if (signal.aborted) throw error
      return ''
    }
  }
  let title = isResidentThread ? await resolve() : ''
  if (title === '') title = normalizeUsageTitle(foldSessionTitle(snapshot.events)?.title)
  if (title === '' && !isResidentThread) title = await resolve()
  const parentId = header.origin === 'subagent' ? header.parentSession ?? '' : ''
  const into = { points: [] as UsagePoint[], calls: [] as UsageCall[], messages: [] as UsageMessage[] }
  const folded = foldUsage(sessionId, title === '' ? undefined : title, snapshot.events, into, earliest, parentId)
  return { earliest, ...into, ...folded }
}

function finite(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0
}
