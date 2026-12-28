/** The agents of the current round above the composer: what each one is doing, and what the person can do about it. */

import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { GroupFloorQueue, InboxEntity, RoundAgentPhase, RoundAgentState } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { ApprovalRequest } from './ChannelApprovalBar.tsx'
import { PersonAvatar } from './Faces.tsx'
import { failureText } from './failure.ts'
import type { Directory } from './model.ts'
import type { ActFn, MessagesT } from './types.ts'
import css from './RoundBar.module.css'

/** Longest a stop or continue waits for its answer before it reads as failed. */
const ANSWER_LIMIT_MS = 10_000
const ACTIVE: ReadonlySet<RoundAgentPhase> = new Set(['queued', 'starting', 'running', 'waiting-approval'])
const CONTINUABLE: ReadonlySet<RoundAgentPhase> = new Set(['interrupted', 'failed', 'stopped'])
/** Request key of the whole round. */
const ALL = ''
const MAX_TURN_FOLD_ENTRIES = 200

interface TurnAgentStamp {
  readonly phase: RoundAgentPhase
}

interface TurnFoldEntry {
  readonly allDone: boolean
  readonly agents: ReadonlyMap<string, TurnAgentStamp>
  readonly manual: boolean | undefined
}

const TURN_FOLD_MEMORY = new Map<string, TurnFoldEntry>()

function rememberTurnFold(key: string, entry: TurnFoldEntry): void {
  if (TURN_FOLD_MEMORY.has(key)) TURN_FOLD_MEMORY.delete(key)
  else if (TURN_FOLD_MEMORY.size >= MAX_TURN_FOLD_ENTRIES) {
    const oldest = TURN_FOLD_MEMORY.keys().next().value
    if (oldest !== undefined) TURN_FOLD_MEMORY.delete(oldest)
  }
  TURN_FOLD_MEMORY.set(key, entry)
}

function syncTurnFoldEntry(prev: TurnFoldEntry | undefined, agents: readonly RoundAgentState[]): TurnFoldEntry {
  const allDone = agents.length > 0 && agents.every(agent => agent.phase === 'done')
  const snapshot = new Map<string, TurnAgentStamp>(
    agents.map(agent => [agent.resident, { phase: agent.phase }]),
  )
  if (prev === undefined) return { allDone, agents: snapshot, manual: undefined }
  const justFinishedAll = !prev.allDone && allDone
  const newlyAsking = agents.some(agent => agent.phase === 'waiting-approval'
    && prev.agents.get(agent.resident)?.phase !== 'waiting-approval')
  // A round the person folded opens again only for a question; one they opened folds once everyone is done.
  const manual = newlyAsking || (justFinishedAll && prev.manual === true) ? undefined : prev.manual
  return { allDone, agents: snapshot, manual }
}

/** Props of {@link RoundBar}. */
export interface RoundBarProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly conv: string
  readonly queue: GroupFloorQueue
  /** Open approval requests the agents of this round are waiting on. */
  readonly approvals: readonly InboxEntity[]
  readonly act: ActFn
  readonly cards?: ApprovalCards | undefined
  /** Show the session of one agent's turn. */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  /** End what else runs in the conversation when the whole round is stopped. */
  readonly onStopRound?: (() => void) | undefined
  /** The person may only read. */
  readonly viewer?: boolean | undefined
}

interface Request {
  readonly kind: 'stop' | 'continue'
  /** Why it failed; absent while it is under way. */
  readonly failed?: string
}

function elapsed(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  const rest = String(seconds % 60).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${String(minutes)}:${rest}` : `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, '0')}:${rest}`
}

/**
 * Render one row for each agent of the round, with stop, continue, open-session and approval controls. A round whose
 * agents all finished is folded to one line.
 * @param props - round, directory, action runner and translator.
 * @returns the round bar.
 */
export function RoundBar({ t, dir, conv, queue, approvals, act, cards, onOpenSession, onStopRound, viewer }: RoundBarProps): ReactNode {
  const { agents, round } = queue
  const active = agents.filter(agent => ACTIVE.has(agent.phase))
  const continuable = agents.filter(agent => CONTINUABLE.has(agent.phase))
  const allDone = agents.length > 0 && agents.every(agent => agent.phase === 'done')
  const failed = agents.filter(agent => agent.phase === 'failed').length
  const turnKey = `${conv}:${round}`
  const [, bumpFold] = useState(0)
  const syncedFold = syncTurnFoldEntry(TURN_FOLD_MEMORY.get(turnKey), agents)
  const expanded = syncedFold.manual ?? !allDone
  useEffect(() => {
    rememberTurnFold(turnKey, syncedFold)
  }, [turnKey, syncedFold])
  const toggleExpanded = (): void => {
    rememberTurnFold(turnKey, { ...syncedFold, manual: !expanded })
    bumpFold(count => count + 1)
  }
  const [now, setNow] = useState(() => Date.now())
  const ticking = active.length > 0
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [ticking])
  const [requests, setRequests] = useState<ReadonlyMap<string, Request>>(new Map())

  const ask = (kind: Request['kind'], resident: string): void => {
    const put = (request: Request | undefined): void => {
      setRequests((held) => {
        const next = new Map(held)
        if (request === undefined) next.delete(resident)
        else next.set(resident, request)
        return next
      })
    }
    put({ kind })
    if (kind === 'stop' && resident === ALL) onStopRound?.()
    const only = resident === ALL ? {} : { resident }
    let limit: ReturnType<typeof setTimeout> | undefined
    const answer = Promise.race([
      act(kind === 'stop' ? 'stopChannelAgents' : 'continueRound', { conv, ...(kind === 'stop' ? {} : { round }), ...only })
        .then(outcome => outcome.ok ? undefined : failureText(t, outcome)),
      new Promise<string>((resolve) => { limit = setTimeout(() => { resolve(t('round.noAnswer')) }, ANSWER_LIMIT_MS) }),
    ])
    void answer.catch((_lost: unknown) => t('cannotReachTheWorkspaceTry')).then((failed) => {
      clearTimeout(limit)
      put(failed === undefined ? undefined : { kind, failed })
    })
  }

  const whole = requests.get(ALL)
  const pending = (kind: Request['kind'], resident: string): boolean => [requests.get(resident), whole]
    .some(request => request?.kind === kind && request.failed === undefined)

  const failure = (resident: string, request: Request | undefined): ReactNode => {
    // A request that did not get through no longer matters once the round shows its effect.
    if (request?.failed === undefined) return null
    const still = resident === ALL ? (request.kind === 'stop' ? active : continuable).length > 0 : true
    if (!still) return null
    return (
      <div className={css.failure} role="alert">
        <span>{t(request.kind === 'stop' ? 'round.stopFailed' : 'round.continueFailed', { detail: request.failed })}</span>
        <Button size="xs" variant="ghost" onClick={() => { ask(request.kind, resident) }}>{t('retry')}</Button>
      </div>
    )
  }

  const status = (agent: RoundAgentState): string => {
    if (ACTIVE.has(agent.phase) && pending('stop', agent.resident)) return t('round.stopping')
    if (CONTINUABLE.has(agent.phase) && pending('continue', agent.resident)) return t('round.continuing')
    const phase = t(`round.phase.${agent.phase}`)
    // A stop the person asked for needs no reason.
    const why = agent.reason === undefined || agent.reason === 'person-stopped' ? '' : ` · ${t(`round.reason.${agent.reason}`)}`
    return `${phase}${why}${agent.withoutMemory === true ? ` · ${t('round.withoutMemory')}` : ''}`
  }

  return (
    <section className={css.round} aria-label={t('round.label')} data-round-bar={round} data-expanded={expanded ? 'true' : 'false'}>
      <div className={css.head}>
        <button type="button" className={css.toggle} aria-expanded={expanded} onClick={toggleExpanded}>
          <IconChevronDownOutlineRegular size={12} aria-hidden="true" className={css.chev} />
          <span className={css.summary}>
            {allDone
              ? t('round.allDone', { total: agents.length })
              : t('round.progress', { done: agents.filter(agent => agent.phase === 'done').length, total: agents.length })}
            {!expanded && failed > 0 && ` · ${t('round.failedCount', { count: failed })}`}
          </span>
        </button>
        {viewer !== true && continuable.length > 1 && active.length === 0 && (
          <Button size="xs" variant="ghost" disabled={pending('continue', ALL)} onClick={() => { ask('continue', ALL) }}>
            {t('round.continueAll')}
          </Button>
        )}
        {viewer !== true && active.length > 0 && (
          <Button size="xs" variant="ghost" disabled={pending('stop', ALL)} onClick={() => { ask('stop', ALL) }}>
            {pending('stop', ALL) ? t('round.stopping') : t('floor.stopTurn')}
          </Button>
        )}
      </div>
      {failure(ALL, whole)}
      {expanded && (
        <ul className={css.list}>
          {agents.map((agent) => {
            const name = dir.name(agent.resident)
            const { sessionId } = agent
            const asked = agent.phase === 'waiting-approval'
              ? approvals.filter(item => item.agent === agent.resident)
              : []
            return (
              <li key={agent.resident} data-phase={agent.phase}>
                <div className={css.row}>
                  <PersonAvatar dir={dir} id={agent.resident} size={20} />
                  <span className={css.name} title={name}>{name}</span>
                  <span className={css.status} role="status">{status(agent)}</span>
                  {ACTIVE.has(agent.phase) && <span className={css.time}>{elapsed(agent.since, now)}</span>}
                  <span className={css.actions}>
                    {sessionId !== undefined && onOpenSession !== undefined && (
                      <Button size="xs" variant="ghost" aria-label={t('round.openSessionOf', { name })}
                        onClick={() => { onOpenSession(sessionId) }}>{t('openSession')}</Button>
                    )}
                    {viewer !== true && ACTIVE.has(agent.phase) && (
                      <Button size="xs" variant="ghost" aria-label={t('round.stopOf', { name })} disabled={pending('stop', agent.resident)}
                        onClick={() => { ask('stop', agent.resident) }}>{t('round.stop')}</Button>
                    )}
                    {viewer !== true && CONTINUABLE.has(agent.phase) && (
                      <Button size="xs" variant="ghost" aria-label={t('round.continueOf', { name })}
                        disabled={pending('continue', agent.resident)}
                        onClick={() => { ask('continue', agent.resident) }}>{t('round.continue')}</Button>
                    )}
                  </span>
                </div>
                {failure(agent.resident, requests.get(agent.resident))}
                {viewer !== true && asked[0] !== undefined && (
                  <ApprovalRequest current={asked[0]} pendingCount={asked.length} agentName={name} act={act} t={t} cards={cards} />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
