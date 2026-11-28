/** Native conversation occurrences tied to an authorized channel delivery. */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { SessionReference } from '@moonweaveai/dsh-api-session-controller/client'
import type { InjectFace, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-session/client'
import { Button, MarkdownText, StateDot, type AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceChatPort } from './port.ts'
import type { SpaceChatTranslate } from './model.ts'
import type { ChatRunReply, ChatRunView } from './types.ts'
import css from './SpaceChat.module.css'

/** A stored message and native Session linked by a successful delivery. */
export interface ChatRunTarget {
  readonly channelId: string
  readonly messageId: string
  readonly run: ChatRunView
}

/** Region a channel route can open in the authorized native Session. */
export type RunOwner = ChatRunTarget & { readonly region: 'transcript' | 'composer' | 'full'; readonly composerFallback?: ReactNode }

/** Channel deliveries eligible for the native approval seat. */
export interface SpaceChatApprovalOwner {
  /** Authorized run targets in selection order. */
  readonly runs: readonly ChatRunTarget[]
  /** Channel composer shown when no run has a pending approval. */
  readonly composerFallback: ReactNode
  /** Open the selected run in its native Session scope. */
  readonly renderRun: (run: RunOwner) => ReactNode
}

/** Native Session region and decision guard for a retained channel run. */
export type SpaceChatSessionOwner = Omit<RunOwner, 'run'> & {
  /** Recheck channel membership and the delivery before answering. */
  readonly allowPendingInteraction: () => Promise<boolean>
}

/** Latest delivery per resident, and the renderer that receives each resident's live state. */
export interface SpaceChatStatesOwner {
  /** Authorized deliveries of the open conversation, newest first. */
  readonly runs: readonly ChatRunTarget[]
  /** Render with the state of every resident that has a delivery, keyed by resident id. */
  readonly render: (states: Readonly<Record<string, AgentAvatarState>>) => ReactNode
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Read the live state of each resident that has a delivery in the open conversation. */
    'spaceChat.states': { kind: 'single'; scope: 'root'; owner: SpaceChatStatesOwner }
    /** Acquire a native Session occurrence for a visible channel run. */
    'spaceChat.run': { kind: 'single'; scope: 'root'; owner: RunOwner }
    /** Pick an approval among the channel’s active, authorized runs. */
    'spaceChat.approval': { kind: 'single'; scope: 'root'; owner: SpaceChatApprovalOwner }
    /** Place the native transcript or composer in the retained Session scope. */
    'spaceChat.run.session': { kind: 'single'; scope: 'session'; owner: SpaceChatSessionOwner }
  }
}

declare module '@moonweaveai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Native transcript or approval shown from a channel delivery. */
    spaceChatRun: unknown
  }
}

/** Real Session retention and the channel’s authorization endpoint. */
export interface NativeRunInjected {
  readonly retainRun: (id: string, signal: AbortSignal) => SessionReference
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
}

type NativeRunProps = PropsRuntime<'spaceChat.run'> & PropsRenderSlots<'spaceChat.run.session'> & InjectFace<NativeRunInjected>

async function authorized(
  port: SpaceChatPort, channelId: string, messageId: string, sessionId: string, approval: boolean, signal?: AbortSignal,
): Promise<boolean> {
  try {
    const result = await port.getTimeline({ channelId }, signal)
    return result.ok && result.value.messages.some(message => message.id === messageId
      && message.runs?.some(run => run.sessionId === sessionId && (!approval || run.canApprove)) === true)
  } catch {
    return false
  }
}

/**
 * Keep an authorized resident Session alive while its transcript or approval is visible.
 * @param props - authorized run seat, its renderer, and the native retention command.
 * @returns the shared native Conversation, a loading state, or a retryable refusal.
 */
export function NativeRun(props: NativeRunProps): ReactNode {
  return props.region !== 'composer' && props.run.scopedReply && props.port.getRunReply !== undefined
    ? <ScopedReply {...props} getRunReply={props.port.getRunReply} />
    : <NativeSessionRun {...props} />
}

function ScopedReply({ channelId, messageId, run, t, getRunReply }: ChatRunTarget & {
  readonly t: SpaceChatTranslate
  readonly getRunReply: NonNullable<SpaceChatPort['getRunReply']>
}): ReactNode {
  const [reply, setReply] = useState<ChatRunReply>({ status: 'pending' })
  const [attempt, setAttempt] = useState(0)
  const { sessionId } = run
  const labels = useMemo(() => ({
    code: { copyLabel: t('run.copy'), copiedLabel: t('run.copied') }, footnotes: t('run.footnotes'),
  }), [t])
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let delay = 1_000
    setReply({ status: 'pending' })
    async function read(): Promise<void> {
      try {
        const outcome = await getRunReply({ channelId, messageId, sessionId }, abort.signal)
        if (abort.signal.aborted) return
        if (!outcome.ok) { setReply({ status: 'unavailable' }); return }
        setReply(outcome.value)
        if (outcome.value.status === 'pending') {
          timer = setTimeout(() => { void read() }, delay)
          delay = Math.min(delay * 2, 5_000)
        }
      } catch {
        if (!abort.signal.aborted) setReply({ status: 'unavailable' })
      }
    }
    void read()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [attempt, channelId, getRunReply, messageId, sessionId])
  if (reply.status === 'ready') return <div className={css.runReply}><MarkdownText text={reply.markdown} labels={labels} /></div>
  if (reply.status === 'pending') return <div className={css.runLoading} role="status" aria-label={t('run.loading')}><StateDot state="ongoing" /></div>
  return <div className={css.notice} role="status">
    <p className={css.problem}>{t('run.replyUnavailable')}</p>
    <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
  </div>
}

function NativeSessionRun({
  run, channelId, messageId, region, composerFallback, retainRun, port, t, SessionProvider, useSessionAccess, renderSlot,
}: NativeRunProps) {
  const { sessionId } = run
  const readable = useSessionAccess(sessionId as SessionId, 'session/page')
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ id: string; reference: SessionReference | null }>()
  const verify = useCallback(() => readable
    ? authorized(port, channelId, messageId, sessionId, true) : Promise.resolve(false), [readable, port, channelId, messageId, sessionId])
  useEffect(() => {
    if (!readable) return
    const cancellation = new AbortController()
    let reference: SessionReference | undefined
    setResult(undefined)
    void (async () => {
      try {
        if (region === 'full' && !await authorized(port, channelId, messageId, sessionId, false, cancellation.signal)) {
          throw new Error('Channel run is unavailable')
        }
        if (cancellation.signal.aborted) return
        reference = retainRun(sessionId, cancellation.signal)
        await reference.ready
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the effect cleanup can abort while the reference is awaited.
        if (!cancellation.signal.aborted) setResult({ id: sessionId, reference })
      } catch {
        if (!cancellation.signal.aborted) setResult({ id: sessionId, reference: null })
      }
    })()
    return () => { cancellation.abort(); reference?.release() }
  }, [attempt, channelId, messageId, port, readable, region, retainRun, sessionId])

  if (!readable || result?.reference === null) return <>
    <div className={css.notice} role="alert">
      <p className={css.problem}>{t('run.unavailable')}</p>
      <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
    </div>
    {region === 'composer' && composerFallback}
  </>
  if (result?.id !== sessionId) return <div className={css.runLoading} role="status"
    aria-label={t('run.loading')}><StateDot state="ongoing" /></div>
  return <SessionProvider session={result.reference}>{renderSlot('spaceChat.run.session', {
    channelId, messageId, region, composerFallback, allowPendingInteraction: verify,
  })}</SessionProvider>
}

/**
 * Render the production transcript and approval flow in the retained Session.
 * @param props - authorized occurrence region and native factory renderer.
 * @returns genuine streaming Session output or an elected approval composer.
 */
export function NativeRunSession({ region, channelId, messageId, composerFallback, allowPendingInteraction, renderFactorySlot }:
PropsRuntime<'spaceChat.run.session'> & PropsRenderFactories) {
  return renderFactorySlot('conversation.content', {
    variant: 'embedded',
    phase: 'active',
    hero: false,
    ...(region === 'composer' ? { region: 'composer', composerFallback, allowPendingInteraction } as const
      : { region: 'transcript', chatOrigin: { channelId, messageId } } as const),
  })
}

/**
 * Give the composer seat to a pending approval from the most recent eligible Session.
 * @param props - ordered authorized runs, standard Session state, and the channel composer.
 * @returns native approval while one is pending, or the channel composer.
 */
export function NativeApprovalSeat({ runs, composerFallback, useSessionStatus, renderRun }:
PropsRuntime<'spaceChat.approval'>) {
  const pending = useSessionStatus(status => runs.find(target =>
    status.get(target.run.sessionId as SessionId)?.pendingInteraction?.kind === 'approval'))
  if (pending === undefined) return composerFallback
  return renderRun({ ...pending, region: 'composer', composerFallback })
}

const STATE_KEYS: readonly AgentAvatarState[] = ['idle', 'thinking', 'working', 'waiting', 'blocked', 'done']

/**
 * Derive each resident's avatar state from the shared Session status: a frozen thread is blocked, a pending
 * interaction is waiting, a running turn is working, an unacknowledged stop is done, anything else idle.
 * @param props - the deliveries, newest first, and the Session status hook.
 * @returns the rendering supplied by the owner, called with the current states.
 */
export function NativeAgentStates({ runs, render, useSessionStatus }: PropsRuntime<'spaceChat.states'>) {
  const latest = new Map<string, ChatRunTarget>()
  for (const target of runs) if (!latest.has(target.run.resident.id)) latest.set(target.run.resident.id, target)
  // The selector returns one string so the hook sees an unchanged value until a state actually changes.
  const encoded = useSessionStatus(status => [...latest.entries()].map(([resident, target]) => {
    const current = status.get(target.run.sessionId as SessionId)
    const state: AgentAvatarState = target.run.frozenReason !== undefined ? 'blocked'
      : current?.pendingInteraction !== undefined ? 'waiting'
        : current?.running === true ? 'working' : current?.completionUnread === true ? 'done' : 'idle'
    return `${resident}=${state}`
  }).join('|'))
  const states: Record<string, AgentAvatarState> = {}
  for (const entry of encoded.split('|')) {
    const [resident, state] = entry.split('=')
    if (resident !== undefined && resident !== '' && STATE_KEYS.some(key => key === state)) states[resident] = state as AgentAvatarState
  }
  return render(states)
}
