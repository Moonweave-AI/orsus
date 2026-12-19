/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { BotState } from './Bot.tsx'
import { cx } from '../kit/cx.ts'
import { Bot, botLook, useLabTheme } from './Bot.tsx'
import { useLabT, type LabCopyKey } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'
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
  listening: { state: 'idle', ring: 'pulse', tone: 'var(--dsx-info-dot)', look: { x: 0, y: 0.25 }, labelKey: 'kListening' },
  thinking: { state: 'thinking', ring: 'pulse', tone: 'var(--dsx-ring-stroke)', look: { x: 0.25, y: -0.2 }, labelKey: 'kThinking' },
  reading: { state: 'working', ring: 'sweep', tone: 'var(--dsx-info-dot)', labelKey: 'kReading' },
  tool: { state: 'working', ring: 'sweep', tone: 'var(--dsx-ring-stroke)', labelKey: 'kUsingATool' },
  writing: { state: 'working', mood: 'happy', ring: 'sweep', tone: 'var(--dsx-ring-stroke)', labelKey: 'kWriting' },
  approval: { state: 'waiting', ring: 'slow', tone: 'var(--dsx-warn-dot)', labelKey: 'kWaitingForApproval' },
  blocked: { state: 'blocked', ring: 'shake', tone: 'var(--dsx-danger-dot)', labelKey: 'kBlocked' },
  handoff: { state: 'working', ring: 'sweep', tone: 'var(--dsx-success-dot)', look: { x: 1, y: 0 }, labelKey: 'kHandingOff' },
  done: { state: 'done', mood: 'happy', ring: 'flash', tone: 'var(--dsx-success-dot)', labelKey: 'kDone' },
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
const NOOP_SUBSCRIBE = () => () => {}
const readIdle = () => IDLE

const lookStore = new Map<string, string>()
const lookSubs = new Set<() => void>()
let lookNotifyQueued = false
const notifyLooks = () => {
  if (lookNotifyQueued) return
  lookNotifyQueued = true
  queueMicrotask(() => {
    lookNotifyQueued = false
    lookSubs.forEach((fn) => { fn() })
  })
}
const subscribeLooks = (fn: () => void) => { lookSubs.add(fn); return () => { lookSubs.delete(fn) } }
const readNoLook = (): string | undefined => undefined

/**
 * Store or clear a custom persisted avatar specification for one agent id so every surface reflects it immediately.
 * @param agentId - agent identifier.
 * @param avatar - persisted avatar spec (`"<shape>:<color>"`), or undefined/empty to revert to the name default.
 */
export function setAgentLook(agentId: string, avatar: string | undefined): void {
  if (agentId === '') return
  const clean = avatar?.trim() ?? ''
  const prev = lookStore.get(agentId)
  if (clean === '') {
    if (prev !== undefined) { lookStore.delete(agentId); notifyLooks() }
  } else if (prev !== clean) {
    lookStore.set(agentId, clean)
    notifyLooks()
  }
}

/**
 * Sync persisted avatar specifications from a workspace person list into the shared avatar registry.
 * @param entries - entities with `id` and optional `avatar` field.
 */
export function syncAgentLooks(entries: Iterable<{ readonly id: string; readonly avatar?: string | undefined }>): void {
  let changed = false
  for (const entry of entries) {
    if (entry.id === '') continue
    const clean = entry.avatar?.trim() ?? ''
    const prev = lookStore.get(entry.id)
    if (clean === '') {
      if (prev !== undefined) { lookStore.delete(entry.id); changed = true }
    } else if (prev !== clean) {
      lookStore.set(entry.id, clean)
      changed = true
    }
  }
  if (changed) notifyLooks()
}

/**
 * Subscribe to the persisted avatar specification for one agent id.
 * @param agentId - agent identifier.
 * @returns persisted avatar spec if registered, else undefined.
 */
export function useAgentLook(agentId: string): string | undefined {
  const active = agentId !== ''
  return useSyncExternalStore(active ? subscribeLooks : NOOP_SUBSCRIBE, active ? () => lookStore.get(agentId) : readNoLook, readNoLook)
}

/** Current activity of one agent, its transient reaction and gaze, plus `set` and `emit` bound to the id. */
export function useAgentActivity(agentId: string) {
  const active = agentId !== ''
  const snap = useSyncExternalStore(active ? subscribe : NOOP_SUBSCRIBE, active ? () => get(agentId) : readIdle)
  return { ...snap, spec: ACTIVITY[snap.activity], set: (a: Activity) =>{  setAgentActivity(agentId, a) }, emit: (e: AgentEvent, p?: Parameters<typeof emitAgentEvent>[2]  ) =>{  emitAgentEvent(agentId, e, p) } }
}

/** At most MAX_HEAVY animated renderers run at once; others fall back to the static frame plus CSS ring until a slot frees up. */
export const MAX_HEAVY = 24
const heavy = new Set<symbol>()
const waiters = new Set<() => boolean>()
function useHeavySlot(wanted: boolean) {
  const [granted, setGranted] = useState(false)
  useEffect(() => {
    if (!wanted) { setGranted(false); return }
    const id = Symbol('heavy')
    const claim = () => {
      if (heavy.has(id) || heavy.size >= MAX_HEAVY) return false
      heavy.add(id)
      setGranted(true)
      return true
    }
    if (!claim()) waiters.add(claim)
    return () => {
      waiters.delete(claim)
      if (heavy.delete(id)) {
        for (const wake of [...waiters]) {
          if (heavy.size >= MAX_HEAVY) break
          if (wake()) waiters.delete(wake)
        }
      }
    }
  }, [wanted])
  return granted
}

/**
 * Cheap presence indicator for dense rows: a status dot (or a ring around `children`) animated with CSS only.
 * Pass `agentId` to follow the shared activity, or `activity` for a fixed one. Reduced motion stops the animation.
 */
export function AgentPresence({ agentId, activity, size = 8, variant = 'dot', animated = true, children, className }: { agentId?: string | undefined; activity?: Activity | undefined; size?: number | undefined; variant?: 'dot' | 'ring' | undefined; animated?: boolean | undefined; children?: ReactNode | undefined; className?: string | undefined }) {
  const t = useLabT(); const live = useAgentActivity(activity === undefined ? (agentId ?? '') : '')
  const a = activity ?? (agentId ? live.activity : 'idle'); const spec = ACTIVITY[a]
  const ring: Ring = animated ? spec.ring : 'none'
  const st = { '--ps': `${size}px`, '--pc': spec.tone } as CSSProperties
  if (variant === 'ring') return <span className={cx(css.prsWrap, className)} style={st}>{children}<i className={css.prsRing} data-ring={ring} aria-hidden /></span>
  return <i className={cx(css.prsDot, className)} data-ring={ring} data-act={a} style={st} role="img" aria-label={t(spec.labelKey)} />
}

/**
 * Agent avatar bound to the shared activity. `live` (default `true`) requests the animated open-bot-avatar renderer (granted for at most 24 avatars at once, waking waiting avatars as slots free up; otherwise a static frame with the same ring and reactions).
 * With `live={false}` the avatar does not subscribe to the shared activity store and renders a calm static SVG face with zero animation or reactions. With `live={true}` it animates only while active or reacting.
 * @param props - agent id, display name, explicit avatar override, size, live/activity/presence/online flags.
 * @returns the rendered agent avatar element.
 */
export function AgentAvatar({ agentId, name, avatar, size = 32, live = true, activity: forced, presence = true, online = false }: { agentId: string; name?: string | undefined; avatar?: string | undefined; size?: number | undefined; live?: boolean | undefined; activity?: Activity | undefined; presence?: boolean | undefined; online?: boolean | undefined }) {
  const snap = useAgentActivity(live ? agentId : '')
  const explicitAvatar = avatar !== undefined && avatar.trim() !== '' ? avatar.trim() : undefined
  const storedAvatar = useAgentLook(explicitAvatar === undefined ? agentId : '')
  const effectiveAvatar = explicitAvatar ?? storedAvatar
  const theme = useLabTheme()
  const botAccent = effectiveAvatar === undefined ? undefined : botLook(name ?? agentId, theme, effectiveAvatar).color
  const a: Activity = live ? (forced ?? snap.activity) : (forced ?? 'idle')
  const spec = ACTIVITY[a]
  const granted = useHeavySlot(live)
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const isAnimating = live && !reduced && (a !== 'idle' || snap.react !== null)
  const reactName = live && isAnimating ? snap.react : null
  const look = live && isAnimating ? (snap.look ?? spec.look ?? null) : null
  const still = !live || spec.still === true || reduced || !isAnimating
  return (
    <span className={css.agav} data-k="agent" data-live={live || undefined} data-online={online ? 'true' : undefined} data-tinted={botAccent !== undefined ? 'true' : undefined} data-act={a} data-dim={a === 'offline' ? 'off' : a === 'paused' ? 'pause' : undefined} style={{ '--s': `${size}px`, '--pc': spec.tone, flexShrink: 0, ...(botAccent === undefined ? {} : { '--bot-accent': botAccent }) } as CSSProperties}>
      <span className={css.agavTile} data-react={reactName ?? undefined}>
        <Bot name={name ?? agentId} avatar={effectiveAvatar} size={Math.round(size * 0.86)} state={live ? spec.state : 'idle'} mood={live ? spec.mood : undefined} lookAt={look} still={still} live={live ? granted : false} />
      </span>
      {live && isAnimating && size >= 28 && spec.ring !== 'none' && <i className={cx(css.prsRing, css.agavRing)} data-ring={spec.ring} aria-hidden />}
      {presence && <AgentPresence activity={a} animated={live && isAnimating} size={Math.max(8, Math.round(size * 0.28))} className={css.agavDot} />}
    </span>
  )
}
