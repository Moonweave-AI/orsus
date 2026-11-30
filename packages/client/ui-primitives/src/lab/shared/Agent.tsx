/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { BotState } from '../Bot.tsx'
import { cx } from '../cx.ts'
import { Bot } from '../Bot.tsx'
import { useLabT, type LabCopyKey } from './copy.ts'
import css from '../lab.module.css'
import { useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'

/** What an agent is doing right now. One value per agent; every surface renders the same activity the same way. */
export type Activity = 'idle' | 'listening' | 'thinking' | 'reading' | 'tool' | 'writing' | 'approval' | 'blocked' | 'handoff' | 'done' | 'paused' | 'offline'
/** Real runtime events the motion reacts to. Send them from the place the event happens (transcript, tool runner, approval host). */
export type AgentEvent = 'mention' | 'typed-to' | 'tool-start' | 'tool-end' | 'token' | 'approval-asked' | 'approval-answered' | 'error' | 'handoff' | 'done' | 'pause' | 'resume' | 'offline' | 'online'
export type Reaction = 'nod' | 'glance' | 'shake' | 'hop' | 'tick'
export type Ring = 'none' | 'sweep' | 'pulse' | 'slow' | 'flash' | 'shake'

export interface ActivitySpec { state: BotState; mood?: 'happy' | undefined; ring: Ring; tone: string; still?: boolean | undefined; look?: { x: number; y: number } | undefined; labelKey: LabCopyKey }
/** Activity to open-bot-avatar state, mood and ring. `tone` is the CSS color of the presence dot and ring. */
export const ACTIVITY: Record<Activity, ActivitySpec> = {
  idle: { state: 'idle', ring: 'none', tone: 'var(--dsw-text-disabled)', labelKey: 'kIdle' },
  listening: { state: 'idle', ring: 'pulse', tone: 'var(--c-info-dot)', look: { x: 0, y: 0.25 }, labelKey: 'kListening' },
  thinking: { state: 'thinking', ring: 'pulse', tone: 'var(--c-accent-dot)', labelKey: 'kThinking' },
  reading: { state: 'working', ring: 'sweep', tone: 'var(--c-info-dot)', labelKey: 'kReading' },
  tool: { state: 'working', ring: 'sweep', tone: 'var(--c-accent-dot)', labelKey: 'kUsingATool' },
  writing: { state: 'working', mood: 'happy', ring: 'sweep', tone: 'var(--c-accent-dot)', labelKey: 'kWriting' },
  approval: { state: 'waiting', ring: 'slow', tone: 'var(--c-warning-dot)', labelKey: 'kWaitingForApproval' },
  blocked: { state: 'blocked', ring: 'shake', tone: 'var(--c-danger-dot)', labelKey: 'kBlocked' },
  handoff: { state: 'working', ring: 'sweep', tone: 'var(--c-success-dot)', look: { x: 1, y: 0 }, labelKey: 'kHandingOff' },
  done: { state: 'done', mood: 'happy', ring: 'flash', tone: 'var(--c-success-dot)', labelKey: 'kDone' },
  paused: { state: 'waiting', ring: 'none', tone: 'var(--dsw-text-3)', labelKey: 'kPaused' },
  offline: { state: 'idle', ring: 'none', tone: 'var(--dsw-text-disabled)', still: true, labelKey: 'kOffline' },
}
export const ACTIVITIES = Object.keys(ACTIVITY) as Activity[]

interface Snap { activity: Activity; since: number; react: Reaction | null; reactAt: number; look: { x: number; y: number } | null }
const store = new Map<string, Snap>(); const subs = new Set<() => void>(); const timers = new Map<string, number>()
const IDLE: Snap = { activity: 'idle', since: 0, react: null, reactAt: 0, look: null }
const notify = () =>{  subs.forEach((f) =>{  f() }) }
const get = (id: string) => store.get(id) ?? IDLE
function put(id: string, patch: Partial<Snap>) { store.set(id, { ...get(id), ...patch }); notify() }
function later(key: string, ms: number, fn: () => void) { clearTimeout(timers.get(key)); timers.set(key, window.setTimeout(fn, ms)) }
const react = (id: string, r: Reaction, look: Snap['look'] = null, ms = 700) => { put(id, { react: r, reactAt: Date.now(), look }); later(`${id}:r`, ms, () =>{  put(id, { react: null, look: null }) }) }
const to = (id: string, a: Activity) =>{  put(id, { activity: a, since: Date.now() }) }

/** Set an agent's activity directly (for example from a session status). */
export function setAgentActivity(id: string, a: Activity) { to(id, a) }
/**
 * Feed a runtime event. Timing: tool-start glances toward the active panel and starts the sweep ring, tool-end nods and returns to thinking, tokens switch to writing with a tick per ~250ms burst,
 * approval-asked hops then waits, approval-answered nods, error shakes and blocks, done hops and settles to idle after 6s, mention and typed-to nod and listen for 1.6s.
 */
export function emitAgentEvent(id: string, e: AgentEvent, payload?: { kind?: 'read' | 'search' | 'write' | 'run' | undefined }  ) {
  const cur = get(id).activity
  switch (e) {
    case 'mention': case 'typed-to': { const back = cur === 'listening' ? 'idle' : cur; react(id, 'nod'); if (cur === 'idle' || cur === 'listening') { to(id, 'listening'); later(`${id}:a`, 1600, () =>{  to(id, back) }) } break }
    case 'tool-start': to(id, payload?.kind === 'read' || payload?.kind === 'search' ? 'reading' : payload?.kind === 'write' ? 'writing' : 'tool')
      react(id, 'glance', { x: 0.8, y: 0.15 })
      break
    case 'tool-end': react(id, 'nod'); to(id, 'thinking'); break
    case 'token': if (cur !== 'writing') to(id, 'writing'); if (Date.now() - get(id).reactAt > 250) react(id, 'tick', null, 220); break
    case 'approval-asked': to(id, 'approval'); react(id, 'hop'); break
    case 'approval-answered': to(id, 'thinking'); react(id, 'nod'); break
    case 'error': to(id, 'blocked'); react(id, 'shake', null, 600); break
    case 'handoff': to(id, 'handoff'); react(id, 'glance', { x: 1, y: 0 }, 900); later(`${id}:a`, 2400, () =>{  to(id, 'idle') }); break
    case 'done': to(id, 'done'); react(id, 'hop'); later(`${id}:a`, 6000, () =>{  to(id, 'idle') }); break
    case 'pause': to(id, 'paused'); break
    case 'resume': to(id, 'idle'); break
    case 'offline': to(id, 'offline'); break
    case 'online': to(id, 'idle'); break
  }
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
/** Current activity of one agent, its transient reaction and gaze, plus `set` and `emit` bound to the id. */
export function useAgentActivity(agentId: string) {
  const snap = useSyncExternalStore(subscribe, () => get(agentId))
  return { ...snap, spec: ACTIVITY[snap.activity], set: (a: Activity) =>{  setAgentActivity(agentId, a) }, emit: (e: AgentEvent, p?: Parameters<typeof emitAgentEvent>[2]  ) =>{  emitAgentEvent(agentId, e, p) } }
}

/** At most MAX_HEAVY animated renderers run at once; others fall back to the static frame plus CSS ring. */
export const MAX_HEAVY = 4
const heavy = new Set<symbol>()
function useHeavySlot(wanted: boolean) {
  const [granted, setGranted] = useState(false)
  useEffect(() => {
    if (!wanted) { setGranted(false); return }
    const id = Symbol('heavy')
    if (heavy.size < MAX_HEAVY) { heavy.add(id); setGranted(true) }
    return () => { heavy.delete(id) }
  }, [wanted])
  return granted
}

/**
 * Cheap presence indicator for dense rows: a status dot (or a ring around `children`) animated with CSS only.
 * Pass `agentId` to follow the shared activity, or `activity` for a fixed one. Reduced motion stops the animation.
 */
export function AgentPresence({ agentId, activity, size = 8, variant = 'dot', children, className }: { agentId?: string | undefined; activity?: Activity | undefined; size?: number | undefined; variant?: 'dot' | 'ring' | undefined; children?: ReactNode | undefined; className?: string | undefined }) {
  const t = useLabT(); const live = useAgentActivity(agentId ?? '')
  const a = activity ?? (agentId ? live.activity : 'idle'); const spec = ACTIVITY[a]
  const st = { '--ps': `${size}px`, '--pc': spec.tone } as CSSProperties
  if (variant === 'ring') return <span className={cx(css.prsWrap, className)} style={st}>{children}<i className={css.prsRing} data-ring={spec.ring} aria-hidden /></span>
  return <i className={cx(css.prsDot, className)} data-ring={spec.ring} data-act={a} style={st} role="img" aria-label={t(spec.labelKey)} />
}

/**
 * Agent avatar bound to the shared activity. `live` requests the animated open-bot-avatar renderer (granted for at most 4 avatars at once; otherwise a static frame with the same ring and reactions).
 * Without `live` the avatar is a calm static face with only the small presence dot (no ring, no animation, neutral tile). With `live` it shows the state ring (1.5px, state tone) and animation: use it for the single focused avatar (open item header, active conversation, peek, org chart card), never in dense lists.
 */
export function AgentAvatar({ agentId, name, size = 32, live, activity: forced, presence = true }: { agentId: string; name?: string | undefined; size?: number | undefined; live?: boolean | undefined; activity?: Activity | undefined; presence?: boolean | undefined }) {
  const snap = useAgentActivity(agentId)
  const a = forced ?? snap.activity; const spec = ACTIVITY[a]
  const granted = useHeavySlot(!!live)
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const look = snap.look ?? spec.look ?? null
  return (
    <span className={css.agav} data-live={live || undefined} data-act={a} data-dim={a === 'offline' ? 'off' : a === 'paused' ? 'pause' : undefined} style={{ '--s': `${size}px`, '--pc': spec.tone } as CSSProperties}>
      <span className={css.agavTile} key={snap.react ? snap.reactAt : 0} data-react={snap.react ?? undefined}>
        <Bot name={name ?? agentId} size={Math.round(size * 0.86)} state={spec.state} mood={spec.mood} lookAt={look} still={spec.still || reduced || !live} live={granted} />
      </span>
      {live && size >= 28 && <i className={cx(css.prsRing, css.agavRing)} data-ring={spec.ring} aria-hidden />}
      {presence && <AgentPresence activity={a} size={Math.max(8, Math.round(size * 0.28))} className={css.agavDot} />}
    </span>
  )
}
