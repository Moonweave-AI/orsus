/**
 * PresenceProvider seam, real OS/browser idle & focus-window sensing, Active Hours + `idleOnly` policy,
 * and Environment Takeover / interactive-turn busy probes so proactive agents never interrupt mid-keystroke
 * or during human environment takeover.
 * @module @moonweaveai/orsus-experimental-intervention/presence
 */

import type { PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { canonicalClientTimeZone, type Clock } from '@moonweaveai/orsus-util-time'
import { localTime } from '@moonweaveai/orsus-experimental-heartbeat'
import { InterventionError } from './errors.ts'

/** Detailed human attention/presence state reported by browser or OS/Electron telemetry. */
export type UserPresenceState = 'active' | 'idle' | 'away' | 'focus' | 'dnd' | 'unknown'

/** Origin of a presence telemetry report. */
export type PresenceSourceKind = 'browser' | 'electron' | 'os' | 'manual' | 'inferred'

/** Telemetry sample pushed from the browser client or Electron `powerMonitor`. */
export interface PresenceTelemetry {
  readonly human: PrincipalId
  readonly state: UserPresenceState
  /** Seconds since the last keyboard/mouse interaction (for example Electron `powerMonitor.getSystemIdleTime()`). */
  readonly idleSeconds?: number | undefined
  /** Whether the application window is currently visible (`document.visibilityState === 'visible'`). */
  readonly windowVisible?: boolean | undefined
  /** Whether the application window currently holds OS/browser focus (`document.hasFocus()`). */
  readonly windowFocused?: boolean | undefined
  /** True while the user is mid-keystroke in a composer or input field. */
  readonly typing?: boolean | undefined
  /** True while the OS foreground application is fullscreen (for example presentation, video, or IDE fullscreen). */
  readonly fullscreen?: boolean | undefined
  /** Optional foreground application or window title reported by Desktop/OS telemetry. */
  readonly activeApp?: string | undefined
  /** Telemetry source; defaults to `browser`. */
  readonly source?: PresenceSourceKind | undefined
  /** Optional sample timestamp in epoch milliseconds; defaults to current clock time. */
  readonly reportedAt?: number | undefined
}

/** Resolved presence snapshot returned by {@link PresenceManager.getPresence}. */
export interface PresenceSnapshot {
  readonly human: PrincipalId
  readonly state: UserPresenceState
  readonly idleSeconds: number
  readonly isIdle: boolean
  readonly windowVisible: boolean
  readonly windowFocused: boolean
  readonly typing: boolean
  /** True while the OS foreground application is fullscreen and telemetry is fresh. */
  readonly fullscreen: boolean
  readonly activeApp?: string | undefined
  readonly source: PresenceSourceKind
  readonly updatedAt: number
  /** True when the last telemetry sample is older than `presenceStaleMs`. */
  readonly stale: boolean
}

/** Active-hours policy governing when proactive interruptions may occur for a human. */
export interface ActiveHoursPolicy {
  /** First allowed local hour (0..23). */
  readonly startHour: number
  /** Exclusive end local hour (1..24); `startHour > endHour` crosses midnight. */
  readonly endHour: number
  /** Canonical IANA time zone. */
  readonly timeZone: string
  /** When true, routine proactive notifications wait until the user is idle. */
  readonly idleOnly?: boolean | undefined
}

/** Pull-based presence provider seam (for example Electron `powerMonitor` or OS focus adapter). */
export interface PresenceProvider {
  readonly name: string
  /**
   * Read live presence telemetry for a human, or `undefined` when this provider has no observation.
   * @param human - principal id.
   * @param nowMs - current epoch milliseconds.
   * @returns telemetry sample or `undefined`.
   */
  readPresence(human: PrincipalId, nowMs: number): PresenceTelemetry | undefined
}

/** Probe reporting whether the human's interactive environment is currently busy (takeover or active turn). */
export interface EnvironmentBusyProbe {
  readonly name: string
  /**
   * Test whether the environment is occupied for `human`.
   * @param human - principal id.
   * @param options - optional calling session id excluded from the interactive-turn probe.
   * @returns `true` when proactive interruptions must wait.
   */
  isBusy(human: PrincipalId, options?: { readonly excludeSessionId?: SessionId | undefined }): boolean
}

/** Combined interrupt-readiness verdict computed from presence, active hours, `idleOnly`, and busy probes. */
export interface InterruptReadiness {
  readonly allowed: boolean
  readonly reason?: string | undefined
  readonly presence: PresenceSnapshot
  readonly withinActiveHours: boolean
  readonly busy: boolean
  readonly busyReasons: readonly string[]
}

/** Tunables for {@link PresenceManager}. */
export interface PresenceManagerConfig {
  /** Idle seconds threshold above which a human counts as idle; defaults to 60. */
  readonly idleThresholdSeconds: number
  /** Milliseconds after which pushed telemetry is considered stale; defaults to 120_000. */
  readonly staleAfterMs: number
  /** Default active-hours policy when no per-human policy is set; absent means all hours active. */
  readonly defaultActiveHours?: ActiveHoursPolicy | undefined
  /** Urgency threshold that overrides outside-active-hours or `idleOnly` (never overrides typing or takeover). */
  readonly quietOverrideUrgency: number
}

const VALID_STATES: ReadonlySet<string> = new Set(['active', 'idle', 'away', 'focus', 'dnd', 'unknown'])

/**
 * Validate an {@link ActiveHoursPolicy}.
 * @param policy - candidate active-hours policy.
 * @returns the same policy.
 * @throws InterventionError `INTERVENTION_INVALID_PRESENCE` when hours or time zone are malformed.
 */
export function assertActiveHoursPolicy(policy: ActiveHoursPolicy): ActiveHoursPolicy {
  if (!Number.isInteger(policy.startHour) || policy.startHour < 0 || policy.startHour > 23) {
    throw new InterventionError('activeHours startHour must be an integer in [0, 23]', 'INTERVENTION_INVALID_PRESENCE')
  }
  if (!Number.isInteger(policy.endHour) || policy.endHour < 1 || policy.endHour > 24 || policy.startHour === policy.endHour) {
    throw new InterventionError('activeHours endHour must be an integer in [1, 24] distinct from startHour', 'INTERVENTION_INVALID_PRESENCE')
  }
  if (canonicalClientTimeZone(policy.timeZone) !== policy.timeZone) {
    throw new InterventionError(`activeHours timeZone '${policy.timeZone}' is not a canonical IANA zone`, 'INTERVENTION_INVALID_PRESENCE')
  }
  return policy
}

/**
 * Check whether an instant lies inside an {@link ActiveHoursPolicy}.
 * @param atMs - epoch milliseconds.
 * @param policy - validated active-hours policy.
 * @returns `true` when `atMs` is inside the active window.
 */
export function checkActiveHours(atMs: number, policy: ActiveHoursPolicy): boolean {
  const local = localTime(new Date(atMs), policy.timeZone)
  const hour = Math.floor(local.minutes / 60)
  if (policy.startHour < policy.endHour) {
    return hour >= policy.startHour && hour < policy.endHour
  }
  return hour >= policy.startHour || hour < policy.endHour
}

/** Manages pushed telemetry, pull presence providers, active-hours policies, and environment busy probes. */
export class PresenceManager {
  private readonly reported = new Map<PrincipalId, PresenceTelemetry>()
  private readonly providers: PresenceProvider[] = []
  private readonly busyProbes = new Set<EnvironmentBusyProbe>()
  private readonly policies = new Map<PrincipalId, ActiveHoursPolicy>()

  /**
   * @param clock - time source.
   * @param config - idle, staleness, default active-hours, and override bounds.
   * @param onChange - optional callback invoked on presence or policy updates.
   */
  constructor(
    private readonly clock: Clock,
    private readonly config: PresenceManagerConfig,
    private readonly onChange?: () => void,
  ) {
    if (config.defaultActiveHours !== undefined) assertActiveHoursPolicy(config.defaultActiveHours)
  }

  /**
   * Record pushed browser/Electron/OS presence telemetry for a human.
   * @param telemetry - sample describing state, idle seconds, visibility, focus, and typing.
   * @returns normalized snapshot.
   * @throws InterventionError `INTERVENTION_INVALID_PRESENCE` when fields are malformed.
   */
  reportPresence(telemetry: PresenceTelemetry): PresenceSnapshot {
    if (telemetry.human.trim() === '') {
      throw new InterventionError('presence telemetry requires a non-empty human principal', 'INTERVENTION_INVALID_PRESENCE')
    }
    if (!VALID_STATES.has(telemetry.state)) {
      throw new InterventionError(`invalid presence state '${telemetry.state}'`, 'INTERVENTION_INVALID_PRESENCE')
    }
    if (telemetry.idleSeconds !== undefined && (!Number.isFinite(telemetry.idleSeconds) || telemetry.idleSeconds < 0)) {
      throw new InterventionError('presence idleSeconds must be a nonnegative finite number', 'INTERVENTION_INVALID_PRESENCE')
    }
    const now = this.clock.now().getTime()
    const normalized: PresenceTelemetry = {
      ...telemetry,
      source: telemetry.source ?? 'browser',
      reportedAt: telemetry.reportedAt ?? now,
    }
    this.reported.set(telemetry.human, normalized)
    this.onChange?.()
    return this.getPresence(telemetry.human)
  }

  /**
   * Read the resolved live presence snapshot for a human, consulting pull providers first and then pushed telemetry.
   * @param human - principal id.
   * @returns resolved presence snapshot.
   */
  getPresence(human: PrincipalId): PresenceSnapshot {
    const now = this.clock.now().getTime()
    let sample: PresenceTelemetry | undefined
    for (let index = this.providers.length - 1; index >= 0; index--) {
      const provider = this.providers[index]
      if (provider === undefined) continue
      const candidate = provider.readPresence(human, now)
      if (candidate !== undefined) {
        sample = candidate
        break
      }
    }
    sample ??= this.reported.get(human)
    if (sample === undefined) {
      return {
        human,
        state: 'unknown',
        idleSeconds: 0,
        isIdle: false,
        windowVisible: true,
        windowFocused: false,
        typing: false,
        fullscreen: false,
        source: 'inferred',
        updatedAt: 0,
        stale: true,
      }
    }
    const updatedAt = sample.reportedAt ?? now
    const elapsedSeconds = Math.max(0, (now - updatedAt) / 1000)
    const baseIdleSeconds = sample.idleSeconds ?? (sample.state === 'idle' || sample.state === 'away' ? this.config.idleThresholdSeconds : 0)
    const stale = now - updatedAt > this.config.staleAfterMs
    const idleSeconds = sample.typing === true ? 0 : Math.floor(baseIdleSeconds + (sample.state === 'active' && !stale ? 0 : elapsedSeconds))
    const state: UserPresenceState = sample.typing === true
      ? 'active'
      : sample.state === 'active' && idleSeconds >= this.config.idleThresholdSeconds
        ? 'idle'
        : sample.state
    const isIdle = !sample.typing && (state === 'idle' || state === 'away' || idleSeconds >= this.config.idleThresholdSeconds)
    return {
      human,
      state,
      idleSeconds,
      isIdle,
      windowVisible: sample.windowVisible ?? state !== 'away',
      windowFocused: sample.windowFocused ?? state === 'active',
      typing: sample.typing === true && !stale,
      fullscreen: sample.fullscreen === true && !stale,
      ...(sample.activeApp === undefined ? {} : { activeApp: sample.activeApp }),
      source: sample.source ?? 'browser',
      updatedAt,
      stale,
    }
  }

  /**
   * Check whether a human is currently idle.
   * @param human - principal id.
   * @param minIdleSeconds - optional minimum idle duration; defaults to config `idleThresholdSeconds`.
   * @returns `true` when the human is idle and not typing.
   */
  isUserIdle(human: PrincipalId, minIdleSeconds: number = this.config.idleThresholdSeconds): boolean {
    const snap = this.getPresence(human)
    if (snap.typing) return false
    if (snap.state === 'away') return true
    if (snap.state === 'idle' && snap.idleSeconds >= minIdleSeconds) return true
    return !snap.stale && snap.idleSeconds >= minIdleSeconds
  }

  /**
   * Check whether `at` falls inside the active-hours policy for `human`.
   * @param human - principal id.
   * @param at - epoch milliseconds; defaults to current clock time.
   * @param policy - optional explicit policy override.
   * @returns `true` when within active hours or when no active-hours restriction is configured.
   */
  isWithinActiveHours(human: PrincipalId, at: number = this.clock.now().getTime(), policy?: ActiveHoursPolicy): boolean {
    const resolved = policy ?? this.policies.get(human) ?? this.config.defaultActiveHours
    if (resolved === undefined) return true
    return checkActiveHours(at, resolved)
  }

  /**
   * Evaluate every registered environment busy probe (such as environment takeover or active interactive chat turns).
   * @param human - principal id.
   * @param options - optional calling session id excluded from the interactive-turn probe.
   * @returns whether the environment is busy and the names of probes reporting busy.
   */
  isEnvironmentBusy(
    human: PrincipalId,
    options?: { readonly excludeSessionId?: SessionId | undefined },
  ): { readonly busy: boolean; readonly reasons: readonly string[] } {
    const reasons: string[] = []
    for (const probe of this.busyProbes) {
      if (probe.isBusy(human, options)) reasons.push(probe.name)
    }
    const snap = this.getPresence(human)
    if (snap.typing) reasons.push('typing')
    return { busy: reasons.length > 0, reasons }
  }

  /**
   * Register a pull-based {@link PresenceProvider}.
   * @param provider - provider implementation.
   * @returns idempotent disposer.
   */
  registerPresenceProvider(provider: PresenceProvider): () => void {
    this.providers.push(provider)
    return () => {
      const index = this.providers.indexOf(provider)
      if (index >= 0) this.providers.splice(index, 1)
    }
  }

  /**
   * Register an {@link EnvironmentBusyProbe} (for example environment takeover or active interactive chat turns).
   * @param probe - probe implementation.
   * @returns idempotent disposer.
   */
  registerBusyProbe(probe: EnvironmentBusyProbe): () => void {
    this.busyProbes.add(probe)
    return () => { this.busyProbes.delete(probe) }
  }

  /**
   * Set or clear a per-human {@link ActiveHoursPolicy}.
   * @param human - principal id.
   * @param policy - validated policy, or `undefined` to revert to the default policy.
   */
  setActiveHours(human: PrincipalId, policy: ActiveHoursPolicy | undefined): void {
    if (policy === undefined) {
      this.policies.delete(human)
    } else {
      this.policies.set(human, assertActiveHoursPolicy(policy))
    }
    this.onChange?.()
  }

  /**
   * Read the effective {@link ActiveHoursPolicy} for `human`.
   * @param human - principal id.
   * @returns per-human policy, default policy, or `undefined` if unrestricted.
   */
  getActiveHours(human: PrincipalId): ActiveHoursPolicy | undefined {
    return this.policies.get(human) ?? this.config.defaultActiveHours
  }

  /**
   * Evaluate whether a proactive message may interrupt `human` right now based on typing, takeover/busy probes,
   * DND/focus state, active hours, and `idleOnly` policy.
   * @param human - principal id.
   * @param options - optional urgency, instant, and calling session id excluded from the interactive-turn probe.
   * @returns readiness verdict and diagnostics.
   */
  canInterruptNow(
    human: PrincipalId,
    options: {
      readonly urgency?: number | undefined
      readonly at?: number | undefined
      readonly excludeSessionId?: SessionId | undefined
    } = {},
  ): InterruptReadiness {
    const at = options.at ?? this.clock.now().getTime()
    const urgency = options.urgency ?? 0.5
    const presence = this.getPresence(human)
    const withinActiveHours = this.isWithinActiveHours(human, at)
    const busyStatus = this.isEnvironmentBusy(
      human,
      options.excludeSessionId === undefined ? undefined : { excludeSessionId: options.excludeSessionId },
    )
    const policy = this.getActiveHours(human)
    const override = urgency >= this.config.quietOverrideUrgency

    if (presence.typing) {
      return { allowed: false, reason: 'user-typing', presence, withinActiveHours, busy: true, busyReasons: busyStatus.reasons }
    }
    if (busyStatus.busy) {
      return {
        allowed: false,
        reason: `environment-busy:${busyStatus.reasons[0] ?? 'busy'}`,
        presence,
        withinActiveHours,
        busy: true,
        busyReasons: busyStatus.reasons,
      }
    }
    if (presence.state === 'dnd' && !override) {
      return { allowed: false, reason: 'do-not-disturb', presence, withinActiveHours, busy: false, busyReasons: [] }
    }
    if ((presence.state === 'focus' || presence.fullscreen) && !override) {
      return {
        allowed: false,
        reason: presence.fullscreen ? 'fullscreen-window' : 'focus-window',
        presence,
        withinActiveHours,
        busy: false,
        busyReasons: [],
      }
    }
    if (!withinActiveHours && !override) {
      return { allowed: false, reason: 'outside-active-hours', presence, withinActiveHours, busy: false, busyReasons: [] }
    }
    if (policy?.idleOnly === true && !presence.isIdle && !override) {
      return { allowed: false, reason: 'idle-only-active-user', presence, withinActiveHours, busy: false, busyReasons: [] }
    }
    return { allowed: true, presence, withinActiveHours, busy: false, busyReasons: [] }
  }
}
