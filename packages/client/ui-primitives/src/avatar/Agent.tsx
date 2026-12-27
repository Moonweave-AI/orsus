/** Unified 12-state agent activity store, priority guard, motion hooks, and AgentAvatar/AgentPresence components. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../kit/cx.ts'
import { useLabT, type LabCopyKey } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'
import { Bot, botLook, useLabTheme, type BotState } from './Bot.tsx'

/** What an agent is doing right now. One value per agent; every surface renders the same activity the same way. */
export type Activity = 'idle' | 'listening' | 'thinking' | 'reading' | 'tool' | 'writing' | 'approval' | 'blocked' | 'handoff' | 'done' | 'paused' | 'offline'
/** Real runtime events the motion reacts to. Send them from the place the event happens (transcript, tool runner, approval host). */
export type AgentEvent = 'mention' | 'typed-to' | 'tool-start' | 'tool-end' | 'token' | 'approval-asked' | 'approval-answered' | 'error' | 'handoff' | 'done' | 'pause' | 'resume' | 'offline' | 'online'
/** Transient one-shot reaction drawn by {@link AgentAvatar}. */
export type Reaction = 'nod' | 'glance' | 'shake' | 'hop' | 'tick'
/** Ring animation treatment shown around an active agent avatar. */
export type Ring = 'none' | 'sweep' | 'pulse' | 'slow' | 'flash' | 'shake'

/** Mapping from one R01 activity to bot pose, ring treatment, CSS tone token, and localized copy key. */
export interface ActivitySpec {
  state: BotState
  mood?: 'happy' | undefined
  ring: Ring
  tone: string
  still?: boolean | undefined
  look?: { x: number; y: number } | undefined
  labelKey: LabCopyKey
}

/** Activity to open-bot-avatar state, mood and ring. `tone` is the CSS color of the presence dot and ring. */
export const ACTIVITY: Record<Activity, ActivitySpec> = {
  idle: { state: 'idle', ring: 'none', tone: 'var(--dsw-text-disabled)', labelKey: 'kIdle' },
  listening: { state: 'idle', ring: 'pulse', tone: 'var(--dsw-info-dot)', look: { x: 0, y: 0.25 }, labelKey: 'kListening' },
  thinking: { state: 'thinking', ring: 'pulse', tone: 'var(--dsw-accent)', look: { x: 0.25, y: -0.2 }, labelKey: 'kThinking' },
  reading: { state: 'working', ring: 'sweep', tone: 'var(--dsw-info-dot)', labelKey: 'kReading' },
  tool: { state: 'working', ring: 'sweep', tone: 'var(--dsw-accent)', labelKey: 'kUsingATool' },
  writing: { state: 'working', mood: 'happy', ring: 'sweep', tone: 'var(--dsw-accent)', labelKey: 'kWriting' },
  approval: { state: 'waiting', ring: 'slow', tone: 'var(--dsw-warn-dot)', labelKey: 'kWaitingForApproval' },
  blocked: { state: 'blocked', ring: 'shake', tone: 'var(--dsw-danger-dot)', labelKey: 'kBlocked' },
  handoff: { state: 'working', ring: 'sweep', tone: 'var(--dsw-success-dot)', look: { x: 1, y: 0 }, labelKey: 'kHandingOff' },
  done: { state: 'done', mood: 'happy', ring: 'flash', tone: 'var(--dsw-success-dot)', labelKey: 'kDone' },
  paused: { state: 'waiting', ring: 'none', tone: 'var(--dsw-text-3)', labelKey: 'kPaused' },
  offline: { state: 'idle', ring: 'none', tone: 'var(--dsw-text-disabled)', still: true, labelKey: 'kOffline' },
}

/** Ordered list of all 12 R01 agent activity values. */
export const ACTIVITIES = Object.keys(ACTIVITY) as Activity[]

interface Snap { activity: Activity; since: number; react: Reaction | null; reactAt: number; look: { x: number; y: number } | null }
const store = new Map<string, Snap>()
const subs = new Set<() => void>()
const timers = new Map<string, number>()
const IDLE: Snap = { activity: 'idle', since: 0, react: null, reactAt: 0, look: null }

const APPROVAL_PREEMPTION: ReadonlySet<AgentEvent> = new Set(['approval-asked', 'approval-answered', 'error', 'offline'])
const BLOCKED_PREEMPTION: ReadonlySet<AgentEvent> = new Set(['error', 'resume', 'approval-asked', 'offline'])
const PAUSED_PREEMPTION: ReadonlySet<AgentEvent> = new Set(['resume', 'approval-asked', 'error', 'offline'])
const OFFLINE_PREEMPTION: ReadonlySet<AgentEvent> = new Set(['online', 'resume'])

const notify = (): void => { subs.forEach((f) => { f() }) }
const get = (id: string): Snap => store.get(id) ?? IDLE
function put(id: string, patch: Partial<Snap>): void {
  store.set(id, { ...get(id), ...patch })
  notify()
}
function cancelTimer(key: string): void {
  const handle = timers.get(key)
  if (handle !== undefined) {
    clearTimeout(handle)
    timers.delete(key)
  }
}
function later(key: string, ms: number, fn: () => void): void {
  cancelTimer(key)
  timers.set(key, window.setTimeout(() => {
    timers.delete(key)
    fn()
  }, ms))
}
const react = (id: string, r: Reaction, look: Snap['look'] = null, ms = 700): void => {
  put(id, { react: r, reactAt: Date.now(), look })
  later(`${id}:r`, ms, () => { put(id, { react: null, look: null }) })
}
const to = (id: string, a: Activity): void => {
  if (a === 'approval' || a === 'blocked' || a === 'paused' || a === 'offline') cancelTimer(`${id}:a`)
  put(id, { activity: a, since: Date.now() })
}

/**
 * Set an agent's activity directly (for example from an authoritative session snapshot).
 * @param id - Agent identifier.
 * @param a - Target activity state.
 */
export function setAgentActivity(id: string, a: Activity): void {
  to(id, a)
}

/**
 * Remove stored activity state and cancel pending reaction/auto-settle timers for one agent id.
 * @param id - Agent identifier to clean up.
 */
export function clearAgentActivity(id: string): void {
  cancelTimer(`${id}:a`)
  cancelTimer(`${id}:r`)
  if (store.delete(id)) notify()
}

/**
 * Feed a runtime event with user-intervention priority enforcement:
 * `approval` and `blocked` cannot be overwritten by routine work events (`token`, `tool-start`, `handoff`, `done`).
 * @param id - Agent identifier.
 * @param e - Runtime event.
 * @param payload - Optional tool category for `tool-start`.
 */
export function emitAgentEvent(id: string, e: AgentEvent, payload?: { kind?: 'read' | 'search' | 'write' | 'run' | undefined }): void {
  const cur = get(id).activity
  if (cur === 'approval' && !APPROVAL_PREEMPTION.has(e)) return
  if (cur === 'blocked' && !BLOCKED_PREEMPTION.has(e)) return
  if (cur === 'paused' && !PAUSED_PREEMPTION.has(e)) return
  if (cur === 'offline' && !OFFLINE_PREEMPTION.has(e)) return
  switch (e) {
    case 'mention':
    case 'typed-to': {
      const back = cur === 'listening' ? 'idle' : cur
      react(id, 'nod')
      if (cur === 'idle' || cur === 'listening') {
        to(id, 'listening')
        later(`${id}:a`, 1600, () => { to(id, back) })
      }
      break
    }
    case 'tool-start':
      to(id, payload?.kind === 'read' || payload?.kind === 'search' ? 'reading' : payload?.kind === 'write' ? 'writing' : 'tool')
      react(id, 'glance', { x: 0.8, y: 0.15 })
      break
    case 'tool-end':
      react(id, 'nod')
      to(id, 'thinking')
      break
    case 'token':
      if (cur !== 'writing') to(id, 'writing')
      if (Date.now() - get(id).reactAt > 250) react(id, 'tick', null, 220)
      break
    case 'approval-asked':
      to(id, 'approval')
      react(id, 'hop')
      break
    case 'approval-answered':
      to(id, 'thinking')
      react(id, 'nod')
      break
    case 'error':
      to(id, 'blocked')
      react(id, 'shake', null, 600)
      break
    case 'handoff':
      to(id, 'handoff')
      react(id, 'glance', { x: 1, y: 0 }, 900)
      later(`${id}:a`, 2400, () => { to(id, 'idle') })
      break
    case 'done':
      to(id, 'done')
      react(id, 'hop')
      later(`${id}:a`, 6000, () => { to(id, 'idle') })
      break
    case 'pause':
      to(id, 'paused')
      break
    case 'resume':
      to(id, 'idle')
      break
    case 'offline':
      to(id, 'offline')
      break
    case 'online':
      to(id, 'idle')
      break
  }
}

const subscribe = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f) } }

const BUSY: ReadonlySet<Activity> = new Set(['thinking', 'reading', 'tool', 'writing'])
const readBusy = (): string => [...store].filter(([, snap]) => BUSY.has(snap.activity)).map(([id]) => id).sort().join('\n')

/**
 * Observe every change of the shared activity store.
 * @param listener - called after any agent's activity or reaction changed.
 * @returns disposer.
 */
export function subscribeAgentActivity(listener: () => void): () => void {
  return subscribe(listener)
}

/**
 * The agents that are working right now, from the shared activity store.
 * @returns their ids in a stable order.
 */
export function useBusyAgents(): readonly string[] {
  const key = useSyncExternalStore(subscribe, readBusy, readBusy)
  return useMemo(() => (key === '' ? [] : key.split('\n')), [key])
}
const NOOP_SUBSCRIBE = (): (() => void) => () => {}
const readIdle = (): Snap => IDLE

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
function readReducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia(REDUCED_MOTION_QUERY).matches
}
function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof matchMedia === 'undefined') return () => {}
  const mql = matchMedia(REDUCED_MOTION_QUERY)
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange)
    return () => { mql.removeEventListener('change', onChange) }
  }
  return () => {}
}
/**
 * Subscribe to the host `prefers-reduced-motion: reduce` media query.
 * @returns true when the user prefers reduced motion.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false)
}

function readPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}
function subscribePageVisible(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener('visibilitychange', onChange)
  return () => { document.removeEventListener('visibilitychange', onChange) }
}
function usePageVisible(): boolean {
  return useSyncExternalStore(subscribePageVisible, readPageVisible, () => true)
}

const lookStore = new Map<string, string>()
const lookSubs = new Set<() => void>()
let lookNotifyQueued = false
const notifyLooks = (): void => {
  if (lookNotifyQueued) return
  lookNotifyQueued = true
  queueMicrotask(() => {
    lookNotifyQueued = false
    lookSubs.forEach((fn) => { fn() })
  })
}
const subscribeLooks = (fn: () => void): (() => void) => { lookSubs.add(fn); return () => { lookSubs.delete(fn) } }
const readNoLook = (): string | undefined => undefined

/**
 * Store or clear a custom persisted avatar specification for one agent id so every surface reflects it immediately.
 * @param agentId - agent identifier.
 * @param avatar - persisted avatar spec (`"<shape>:<color>"`) or `v1:` asset ref, or undefined/empty to reset.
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

/**
 * Current activity of one agent, its transient reaction and gaze, plus `set` and `emit` bound to the id.
 * @param agentId - Agent identifier.
 * @returns Activity snapshot, spec, and bound mutators.
 */
export function useAgentActivity(agentId: string) {
  const active = agentId !== ''
  const snap = useSyncExternalStore(active ? subscribe : NOOP_SUBSCRIBE, active ? () => get(agentId) : readIdle)
  return {
    ...snap,
    spec: ACTIVITY[snap.activity],
    set: (a: Activity) => { setAgentActivity(agentId, a) },
    emit: (e: AgentEvent, p?: Parameters<typeof emitAgentEvent>[2]) => { emitAgentEvent(agentId, e, p) },
  }
}

/** At most MAX_HEAVY animated renderers run at once; others fall back to the static frame plus CSS ring until a slot frees up. */
export const MAX_HEAVY = 24
const heavy = new Set<symbol>()
const waiters = new Set<() => boolean>()
function useHeavySlot(wanted: boolean): boolean {
  const [granted, setGranted] = useState(false)
  useEffect(() => {
    if (!wanted) { setGranted(false); return }
    const id = Symbol('heavy')
    const claim = (): boolean => {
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
 * @param props - Agent id, optional forced activity, size, variant, animation toggle, children, and class name.
 * @returns Presence dot or wrapped ring element.
 */
export function AgentPresence({ agentId, activity, size = 8, variant = 'dot', animated = true, decorative = false, children, className }: { agentId?: string | undefined; activity?: Activity | undefined; size?: number | undefined; variant?: 'dot' | 'ring' | undefined; animated?: boolean | undefined; decorative?: boolean | undefined; children?: ReactNode | undefined; className?: string | undefined }) {
  const t = useLabT()
  const live = useAgentActivity(activity === undefined ? (agentId ?? '') : '')
  const a = activity ?? (agentId !== undefined && agentId !== '' ? live.activity : 'idle')
  const spec = ACTIVITY[a]
  const ring: Ring = animated ? spec.ring : 'none'
  const st = { '--ps': `${size}px`, '--pc': spec.tone } as CSSProperties
  if (variant === 'ring') return <span className={cx(css.prsWrap, className)} style={st}>{children}<i className={css.prsRing} data-ring={ring} aria-hidden /></span>
  if (decorative) return <i className={cx(css.prsDot, className)} data-ring={ring} data-act={a} style={st} aria-hidden="true" />
  return <i className={cx(css.prsDot, className)} data-ring={ring} data-act={a} style={st} role="img" aria-label={t(spec.labelKey)} />
}

/**
 * Agent avatar bound to the shared 12-state activity store. Defaults to `live = false` so dense lists render calm
 * declarative static frames without claiming heavy renderer slots. Focused surfaces pass `live={true}`, which honors
 * live `prefers-reduced-motion`, `IntersectionObserver` viewport visibility, `document.visibilityState`, and `MAX_HEAVY`.
 * @param props - agent id, display name, explicit avatar override, size, and live/activity/presence/online flags.
 * @returns the rendered agent avatar element.
 */
export function AgentAvatar({
  agentId,
  name,
  avatar,
  size = 32,
  live = false,
  activity: forced,
  presence = true,
  online = false,
  holdsAtRest = false,
}: {
  agentId: string
  name?: string | undefined
  avatar?: string | undefined
  size?: number | undefined
  live?: boolean | undefined
  activity?: Activity | undefined
  presence?: boolean | undefined
  online?: boolean | undefined
  /** The face holds its pose while the agent is idle or waits for approval; the presence dot keeps its pulse. */
  holdsAtRest?: boolean | undefined
}) {
  // Static avatars show the same state as animated ones; `live` only decides whether they move.
  const snap = useAgentActivity(agentId)
  const explicitAvatar = avatar !== undefined && avatar.trim() !== '' ? avatar.trim() : undefined
  const storedAvatar = useAgentLook(explicitAvatar === undefined ? agentId : '')
  const effectiveAvatar = explicitAvatar ?? storedAvatar
  const theme = useLabTheme()
  const reduced = useReducedMotion()
  const pageVisible = usePageVisible()
  const rootRef = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(true)
  useEffect(() => {
    if (!live || typeof IntersectionObserver === 'undefined') { setInView(true); return }
    const el = rootRef.current
    if (el === null) return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0]
      if (entry !== undefined) setInView(entry.isIntersecting)
    })
    observer.observe(el)
    return () => { observer.disconnect() }
  }, [live])
  const portrait = effectiveAvatar === undefined ? undefined : botLook(name ?? agentId, theme, effectiveAvatar, agentId)
  const botAccent = portrait?.color
  const anime = portrait?.animeSeat !== undefined
  const a: Activity = forced ?? snap.activity
  const spec = ACTIVITY[a]
  const canPlay = live && !reduced && pageVisible && inView && spec.still !== true
  // A moving face repaints every frame, so a page that lists many agents rests the ones doing nothing.
  const resting = holdsAtRest && snap.react === null && (a === 'idle' || a === 'approval')
  const granted = useHeavySlot(canPlay && !resting)
  const isAnimating = canPlay && (anime || a !== 'idle' || snap.react !== null)
  const reactName = isAnimating ? snap.react : null
  const look = isAnimating ? (snap.look ?? spec.look ?? null) : null
  const still = !isAnimating
  return (
    <span ref={rootRef} className={css.agav} data-anime={anime || undefined} data-k="agent" data-live={live || undefined} data-online={online ? 'true' : undefined} data-tinted={botAccent !== undefined ? 'true' : undefined} data-act={a} data-dim={a === 'offline' ? 'off' : a === 'paused' ? 'pause' : undefined} style={{ '--s': `${size}px`, '--pc': spec.tone, flexShrink: 0, ...(botAccent === undefined ? {} : { '--bot-accent': botAccent }) } as CSSProperties}>
      <span className={css.agavTile} data-react={reactName ?? undefined}>
        <Bot
          name={name ?? agentId}
          seedId={agentId}
          avatar={effectiveAvatar}
          size={anime ? size : Math.round(size * 0.86)}
          state={spec.state}
          activity={a}
          mood={spec.mood}
          lookAt={look}
          still={still || resting}
          live={canPlay && !resting ? granted : false}
        />
      </span>
      {/* A waiting agent keeps the presence dot alone; rings mark activity. */}
      {isAnimating && size >= 28 && spec.ring !== 'none' && spec.ring !== 'slow' && <i className={cx(css.prsRing, css.agavRing)} data-ring={spec.ring} aria-hidden />}
      {presence && (
        <AgentPresence activity={a} animated={isAnimating} size={Math.max(8, Math.round(size * 0.28))} className={css.agavDot} />
      )}
    </span>
  )
}
