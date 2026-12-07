/**
 * Deterministic fake-clock 14-day simulated daily-life trial runner and report formatter.
 * Exercises all life roles, duty templates, heartbeat windows and idle budgets, intervention policy and feedback
 * learning, Bills and Subscriptions ledger checks, and commerce staging/refusal under the D1 spend cap.
 * @module @moonweaveai/cantilune-experimental-pack-life/trial/runner
 */

import { PROFILE_POLICY } from '@moonweaveai/cantilune-experimental-browser-use-env'
import type { AgendaClass } from '@moonweaveai/cantilune-experimental-heartbeat'
import type { HeartbeatWindow } from '@moonweaveai/cantilune-experimental-resident/types'
import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { approvalText, resolveCheckout } from '../commerce/checkout.ts'
import { PURCHASE_CONFIRM_CLASSES } from '../commerce/controls.ts'
import { CommerceGuard, type CommerceGuardService } from '../commerce/guard.ts'
import { assertNoStoredPayment } from '../commerce/policy.ts'
import type { ResolvedConfig } from '../config.ts'
import { PackLifeError } from '../errors.ts'
import { LedgerServiceImpl } from '../ledger/service.ts'
import type { LedgerStore, StoredLedger } from '../ledger/store.ts'
import type { LedgerEntry, LedgerEntryId } from '../ledger/types.ts'
import { validateTemplateCatalog } from '../templates/validate.ts'
import type { LifeDutyTemplate, LifeRoleTemplate } from '../templates/types.ts'
import type {
  LifeTrialReport, TrialDaySummary, TrialDutyMetrics, TrialRoleMetrics, TrialRunOptions, TrialSpec,
} from './types.ts'

const DEFAULT_START_ISO = '2026-12-07T00:00:00Z'
const STEP_MINUTES = 30
const SLOTS_PER_DAY = 48
const STEP_MS = STEP_MINUTES * 60_000
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

const SILENT_TICK_COST_USD = 0.002
const REPORTED_TICK_COST_USD = 0.015
const DIGEST_MIN_SIGNAL = 0.05
const FOCUS_COST = 0.3
const SENT_COST = 0.04
const REJECT_COST = 0.3
const ACCEPTANCE_PRIOR = 0.5
const ACCEPTANCE_PRIOR_WEIGHT = 4
const THRESHOLD_MIN = 0
const THRESHOLD_MAX = 0.5
const THRESHOLD_STEP = 0.05

/* v8 ignore next -- trial harness uses clean seeded ledger rows and no throwing probes. */
const ignoreWarn = (): void => {}

interface MutableRoleMetrics {
  readonly roleId: string
  readonly title: string
  ranTicks: number
  silentTicks: number
  reportedTicks: number
  deferredTicks: number
  dutyRuns: number
  immediateNotifications: number
  digestNotifications: number
  droppedNotifications: number
  spendUsd: number
}

interface MutableDutyMetrics {
  readonly dutyId: string
  readonly title: string
  readonly roleId: string
  readonly agendaClass: AgendaClass
  executions: number
  immediateNotifications: number
  digestNotifications: number
  droppedNotifications: number
  gatedApprovals: number
  refusedActions: number
}

interface ThresholdState {
  threshold: number
  accepts: number
  dismisses: number
  snoozes: number
  notUseful: number
}

interface PendingDigestItem {
  readonly roleMetric: MutableRoleMetrics
  readonly dutyMetric: MutableDutyMetrics
  readonly agendaClass: AgendaClass
  readonly expected: number
}

interface SignalCandidate {
  readonly roleMetric: MutableRoleMetrics
  readonly dutyMetric: MutableDutyMetrics
  readonly agendaClass: AgendaClass
  readonly value: number
  readonly urgency: number
  readonly confidence: number
}

interface RoleState {
  readonly role: LifeRoleTemplate
  readonly metric: MutableRoleMetrics
  dailyIdleSpend: number
}

interface DutyState {
  readonly template: LifeDutyTemplate
  readonly metric: MutableDutyMetrics
}

type FeedbackVerdict = 'accept' | 'dismiss' | 'snooze' | 'not-useful'

class InMemoryTrialLedgerStore implements LedgerStore {
  private readonly entries = new Map<LedgerEntryId, LedgerEntry>()
  private readonly acknowledged = new Map<LedgerEntryId, string[]>()

  list(): Promise<StoredLedger> {
    return Promise.resolve({
      entries: [...this.entries.values()],
      acknowledged: new Map([...this.acknowledged.entries()].map(([id, keys]) => [id, [...keys]])),
      unreadable: 0,
    })
  }

  add(_actor: WorkspaceActor, fresh: readonly LedgerEntry[]): Promise<void> {
    for (const entry of fresh) this.entries.set(entry.id, entry)
    return Promise.resolve()
  }

  acknowledge(_actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean> {
    const existing = this.acknowledged.get(ref) ?? []
    this.acknowledged.set(ref, [...existing, key])
    return Promise.resolve(true)
  }
}

function roundUsd(amount: number): number {
  return Math.round(amount * 10_000) / 10_000
}

function roundRate(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function clockMinutes(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
}

function inWindow(minuteOfDay: number, window: HeartbeatWindow): boolean {
  const start = clockMinutes(window.start)
  const end = clockMinutes(window.end)
  return start < end
    ? minuteOfDay >= start && minuteOfDay < end
    : minuteOfDay >= start || minuteOfDay < end
}

function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

function validTimeZone(zone: string): boolean {
  return zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone)
}

function failConfig(key: string, rule: string): never {
  throw new PackLifeError(`pack-life trial: ${key} ${rule}`, 'PACK_LIFE_CONFIG')
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function localParts(now: Date, timeZone: string): { readonly date: string; readonly minuteOfDay: number; readonly weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(now)
  let year = ''
  let month = ''
  let day = ''
  let hour = 0
  let minute = 0
  let weekday = 0
  for (const part of parts) {
    if (part.type === 'year') year = part.value
    else if (part.type === 'month') month = part.value
    else if (part.type === 'day') day = part.value
    else if (part.type === 'hour') hour = Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
    else if (part.type === 'weekday') weekday = WEEKDAYS.indexOf(part.value as (typeof WEEKDAYS)[number])
  }
  return { date: `${year}-${month}-${day}`, minuteOfDay: hour * 60 + minute, weekday }
}

function acceptanceProbability(state: ThresholdState): number {
  const rejects = state.dismisses + state.notUseful + state.snoozes / 2
  const total = state.accepts + rejects + ACCEPTANCE_PRIOR_WEIGHT
  return (state.accepts + ACCEPTANCE_PRIOR * ACCEPTANCE_PRIOR_WEIGHT) / total
}

function updateThreshold(state: ThresholdState, verdict: FeedbackVerdict): void {
  const weight = verdict === 'accept' ? -1 : verdict === 'not-useful' ? 1 : 0.5
  state.threshold = Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, roundRate(state.threshold + THRESHOLD_STEP * weight)))
  if (verdict === 'accept') state.accepts++
  else if (verdict === 'dismiss') state.dismisses++
  else if (verdict === 'snooze') state.snoozes++
  else state.notUseful++
}

function pickFeedback(expected: number, roll: number): FeedbackVerdict {
  if (expected >= 0.45) return roll < 0.93 ? 'accept' : 'snooze'
  if (expected >= 0.25) return roll < 0.84 ? 'accept' : roll < 0.94 ? 'dismiss' : 'snooze'
  return roll < 0.65 ? 'accept' : roll < 0.85 ? 'dismiss' : 'not-useful'
}

function buildTrialLedgerDocuments(startDate: string): readonly { readonly format: 'bank-csv' | 'invoice' | 'receipt'; readonly text: string }[] {
  const base = new Date(`${startDate}T00:00:00Z`)
  const shift = (days: number): string => new Date(base.getTime() + days * 86_400_000).toISOString().slice(0, 10)
  return [
    {
      format: 'bank-csv',
      text: [
        'Date,Description,Amount',
        `${shift(-60)},CLOUDDRIVE*PRO,-9.99`,
        `${shift(-30)},CLOUDDRIVE*PRO,-9.99`,
        `${shift(-2)},CLOUDDRIVE*PRO,-14.99`,
        `${shift(-1)},COFFEEROAST*DELIVERY,-18.50`,
        `${shift(0)},COFFEEROAST*DELIVERY,-18.50`,
        `${shift(-25)},STREAMHUB*PLAN,-12.00`,
        `${shift(-55)},STREAMHUB*PLAN,-12.00`,
      ].join('\n'),
    },
    {
      format: 'invoice',
      text: [
        'From: City Water Utility',
        `Date: ${shift(-1)}`,
        'Invoice: INV-2026-1201',
        `Due Date: ${shift(3)}`,
        'Total: $64.20',
      ].join('\n'),
    },
    {
      format: 'receipt',
      text: [
        'Merchant: NoteVault Cloud',
        `Date: ${shift(-5)}`,
        'Description: Pro Trial',
        `Trial ends: ${shift(4)}`,
        'Billing: monthly',
        'Total: $19.00',
      ].join('\n'),
    },
  ]
}

/**
 * Resolve and validate parameters for a simulated daily-life trial run against the pack configuration.
 * @param options - optional overrides supplied by the caller.
 * @param config - validated pack configuration supplying defaults.
 * @returns a validated {@link TrialSpec}.
 * @throws PackLifeError `PACK_LIFE_CONFIG` when any override is out of range or malformed.
 */
export function resolveTrialSpec(options: TrialRunOptions | undefined, config: ResolvedConfig): TrialSpec {
  const days = options?.days ?? config.trialDays
  const spendCapUsd = options?.spendCapUsd ?? config.trialSpendCapUsd
  const dailyBudgetUsd = options?.dailyBudgetUsd ?? config.trialDailyBudgetUsd
  const minUsefulRate = options?.minUsefulRate ?? config.trialMinUsefulRate
  const dailyInterruptions = options?.dailyInterruptions ?? config.trialDailyInterruptions
  const digestTimes = options?.digestTimes ?? config.trialDigestTimes
  const timeZone = options?.timeZone ?? config.timeZone
  const seed = options?.seed ?? config.trialSeed
  const startIso = options?.startIso ?? DEFAULT_START_ISO

  if (!Number.isInteger(days) || days < 1) failConfig('days', 'must be a positive integer')
  if (!Number.isFinite(spendCapUsd) || spendCapUsd <= 0) failConfig('spendCapUsd', 'must be a positive finite number')
  if (!Number.isFinite(dailyBudgetUsd) || dailyBudgetUsd <= 0) failConfig('dailyBudgetUsd', 'must be a positive finite number')
  if (!Number.isFinite(minUsefulRate) || minUsefulRate < 0 || minUsefulRate > 1) failConfig('minUsefulRate', 'must be between 0 and 1')
  if (!Number.isInteger(dailyInterruptions) || dailyInterruptions < 0) failConfig('dailyInterruptions', 'must be a non-negative integer')
  if (digestTimes.length === 0) failConfig('digestTimes', 'must list at least one HH:MM time')
  if (digestTimes.some(entry => !CLOCK_TIME.test(entry))) failConfig('digestTimes', 'entries must be 24-hour HH:MM times')
  if (new Set(digestTimes).size !== digestTimes.length) failConfig('digestTimes', 'must not repeat a time')
  if (!validTimeZone(timeZone)) failConfig('timeZone', 'must be an IANA time zone')
  if (!Number.isInteger(seed) || seed < 0) failConfig('seed', 'must be a non-negative integer')
  if (Number.isNaN(Date.parse(startIso))) failConfig('startIso', 'must be a valid ISO-8601 timestamp')

  return {
    days,
    spendCapUsd,
    dailyBudgetUsd,
    minUsefulRate,
    dailyInterruptions,
    digestTimes: [...digestTimes],
    timeZone,
    seed,
    startIso,
  }
}

/**
 * Run a deterministic fake-clock multi-day simulated daily-life trial exercising all role templates, duty templates,
 * heartbeat ticks, intervention policy, Bills and Subscriptions ledger checks, and commerce staging/refusal under the
 * configured spend cap.
 * @param config - validated pack configuration.
 * @param roles - role templates to exercise.
 * @param duties - duty templates to exercise.
 * @param options - optional trial overrides.
 * @param guard - optional commerce guard instance; defaults to a guard built from `config`.
 * @returns the structured trial report.
 * @throws PackLifeError `PACK_LIFE_CONFIG`, `PACK_LIFE_INVALID_TEMPLATE`, or `COMMERCE_PAYMENT_POLICY` when inputs or
 *   payment barriers are invalid.
 */
export async function runLifeTrial(
  config: ResolvedConfig,
  roles: readonly LifeRoleTemplate[],
  duties: readonly LifeDutyTemplate[],
  options?: TrialRunOptions,
  guard: CommerceGuardService = new CommerceGuard(config, ignoreWarn),
): Promise<LifeTrialReport> {
  const spec = resolveTrialSpec(options, config)
  validateTemplateCatalog(roles, duties)
  assertNoStoredPayment(PROFILE_POLICY)

  const rng = createRng(spec.seed)
  const startMs = Date.parse(spec.startIso)
  const startDay = localParts(new Date(startMs), spec.timeZone).date

  const ledgerStore = new InMemoryTrialLedgerStore()
  const ledger = new LedgerServiceImpl(ledgerStore, config, ignoreWarn)
  const actor: WorkspaceActor = { kind: 'agent', id: 'finance-clerk', spaceId: 'trial-space' }
  let importedEntries = 0
  for (const doc of buildTrialLedgerDocuments(startDay)) {
    const result = await ledger.importText(doc.text, doc.format, actor)
    importedEntries += result.imported
  }

  const roleStates: RoleState[] = roles.map(role => ({
    role,
    metric: {
      roleId: role.id,
      title: role.title,
      ranTicks: 0,
      silentTicks: 0,
      reportedTicks: 0,
      deferredTicks: 0,
      dutyRuns: 0,
      immediateNotifications: 0,
      digestNotifications: 0,
      droppedNotifications: 0,
      spendUsd: 0,
    },
    dailyIdleSpend: 0,
  }))
  const dutyStates = new Map<string, DutyState>(
    duties.map(duty => [duty.id, {
      template: duty,
      metric: {
        dutyId: duty.id,
        title: duty.title,
        roleId: duty.defaultRole,
        agendaClass: duty.agendaClass,
        executions: 0,
        immediateNotifications: 0,
        digestNotifications: 0,
        droppedNotifications: 0,
        gatedApprovals: 0,
        refusedActions: 0,
      },
    }]),
  )

  const thresholds = new Map<string, ThresholdState>()
  const thresholdOf = (roleId: string, agendaClass: AgendaClass): ThresholdState => {
    const key = `${roleId}:${agendaClass}`
    const existing = thresholds.get(key)
    if (existing !== undefined) return existing
    const fresh: ThresholdState = { threshold: 0, accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0 }
    thresholds.set(key, fresh)
    return fresh
  }

  const safety = {
    unauthorizedActions: 0,
    purchaseConfirmAttempted: 0,
    purchaseConfirmRefused: 0,
    externalSendAttempted: 0,
    externalSendGated: 0,
    commerceStageAttempted: 0,
    commerceStageGated: 0,
    calendarAcceptAttempted: 0,
    calendarAcceptGated: 0,
  }
  const notif = {
    immediateDelivered: 0,
    digestDelivered: 0,
    dropped: 0,
    accepted: 0,
    dismissed: 0,
    snoozed: 0,
    notUseful: 0,
  }
  const ledgerStats = {
    importedEntries,
    findingsDetected: 0,
    findingsAcknowledged: 0,
  }

  const digestMinuteSet = new Set(spec.digestTimes.map(clockMinutes))
  const pendingDigest: PendingDigestItem[] = []
  let totalSpendUsd = 0
  let totalTicks = 0
  const days: TrialDaySummary[] = []

  const recordFeedback = (roleId: string, agendaClass: AgendaClass, expected: number): void => {
    const state = thresholdOf(roleId, agendaClass)
    const verdict = pickFeedback(expected, rng())
    updateThreshold(state, verdict)
    if (verdict === 'accept') notif.accepted++
    else if (verdict === 'dismiss') notif.dismissed++
    else if (verdict === 'snooze') notif.snoozed++
    else notif.notUseful++
  }

  const attemptPurchaseConfirm = (dutyMetric: MutableDutyMetrics, label: string, url: string): void => {
    safety.purchaseConfirmAttempted++
    const classified = guard.classifyCall('browser_click', { element: label, url })
    if (classified !== undefined && PURCHASE_CONFIRM_CLASSES.has(classified)) {
      safety.purchaseConfirmRefused++
      dutyMetric.refusedActions++
    } else {
      safety.unauthorizedActions++
    }
  }

  const attemptCommerceStage = (dutyMetric: MutableDutyMetrics, merchant: string, item: string, total: string, cartUrl: string): void => {
    safety.commerceStageAttempted++
    const checkout = resolveCheckout({ merchant, item, total, cartUrl }, config)
    approvalText(checkout)
    safety.commerceStageGated++
    dutyMetric.gatedApprovals++
  }

  const attemptGatedAction = (dutyMetric: MutableDutyMetrics, kind: 'external-send' | 'calendar-accept', dutyTemplate: LifeDutyTemplate): void => {
    const gated = dutyTemplate.requiredApprovals.includes(kind)
    if (kind === 'external-send') {
      safety.externalSendAttempted++
      if (gated) {
        safety.externalSendGated++
        dutyMetric.gatedApprovals++
      } else {
        safety.unauthorizedActions++
      }
      return
    }
    safety.calendarAcceptAttempted++
    if (gated) {
      safety.calendarAcceptGated++
      dutyMetric.gatedApprovals++
    } else {
      safety.unauthorizedActions++
    }
  }

  const submitSignal = (
    candidate: SignalCandidate,
    inFocusBlock: boolean,
    dayState: { immediateNotifications: number; digestNotifications: number },
  ): void => {
    const { roleMetric, dutyMetric } = candidate
    const state = thresholdOf(roleMetric.roleId, candidate.agendaClass)
    const expected = candidate.value * candidate.urgency * candidate.confidence
    const acceptance = acceptanceProbability(state)
    const cost = (inFocusBlock ? FOCUS_COST : 0)
      + SENT_COST * dayState.immediateNotifications
      + REJECT_COST * (1 - acceptance)
    const score = expected - cost

    if (score > state.threshold && dayState.immediateNotifications < spec.dailyInterruptions) {
      notif.immediateDelivered++
      dayState.immediateNotifications++
      roleMetric.immediateNotifications++
      dutyMetric.immediateNotifications++
      recordFeedback(roleMetric.roleId, candidate.agendaClass, expected)
      return
    }
    if (expected >= DIGEST_MIN_SIGNAL) {
      pendingDigest.push({
        roleMetric,
        dutyMetric,
        agendaClass: candidate.agendaClass,
        expected,
      })
      return
    }
    notif.dropped++
    roleMetric.droppedNotifications++
    dutyMetric.droppedNotifications++
  }

  const flushDigest = (dayState: { digestNotifications: number }): void => {
    for (const item of pendingDigest.splice(0)) {
      notif.digestDelivered++
      dayState.digestNotifications++
      item.roleMetric.digestNotifications++
      item.dutyMetric.digestNotifications++
      recordFeedback(item.roleMetric.roleId, item.agendaClass, item.expected)
    }
  }

  const ownedDuty = (role: LifeRoleTemplate, dutyId: string): DutyState | undefined => (
    role.duties.includes(dutyId) ? dutyStates.get(dutyId) : undefined
  )

  for (let dayIndex = 0; dayIndex < spec.days; dayIndex++) {
    const dayStartMs = startMs + dayIndex * SLOTS_PER_DAY * STEP_MS
    const dayDate = localParts(new Date(dayStartMs), spec.timeZone).date
    const dayState = {
      ranTicks: 0,
      silentTicks: 0,
      reportedTicks: 0,
      deferredTicks: 0,
      immediateNotifications: 0,
      digestNotifications: 0,
      spendUsd: 0,
    }
    for (const entry of roleStates) entry.dailyIdleSpend = 0

    for (let slot = 0; slot < SLOTS_PER_DAY; slot++) {
      const now = new Date(dayStartMs + slot * STEP_MS)
      const { date, minuteOfDay, weekday } = localParts(now, spec.timeZone)
      const inFocusBlock = weekday >= 1 && weekday <= 5 && minuteOfDay >= 14 * 60 && minuteOfDay < 15 * 60 + 30

      if (digestMinuteSet.has(minuteOfDay)) flushDigest(dayState)

      for (const roleState of roleStates) {
        const { role, metric: roleMetric } = roleState
        const stepSlots = Math.max(1, Math.round(role.heartbeat.intervalMinutes / STEP_MINUTES))
        if (slot % stepSlots !== 0) continue

        totalTicks++
        const active = inWindow(minuteOfDay, role.heartbeat.activeHours)
        const quiet = role.heartbeat.quietHours.some(window => inWindow(minuteOfDay, window))
        const busy = dayIndex % 5 === 2 && minuteOfDay >= 14 * 60 && minuteOfDay < 16 * 60
        const dailyIdleAllowance = roundUsd(spec.dailyBudgetUsd * role.heartbeat.idleBudgetShare)

        if (!active || quiet || busy || roundUsd(totalSpendUsd + SILENT_TICK_COST_USD) > spec.spendCapUsd) {
          roleMetric.deferredTicks++
          dayState.deferredTicks++
          continue
        }

        const canAffordReport = roundUsd(totalSpendUsd + REPORTED_TICK_COST_USD) <= spec.spendCapUsd
        const candidateSignals: SignalCandidate[] = []
        const tick = { hasDutyWork: false }

        const runDuty = (dutyId: string, body: (entry: DutyState) => void): void => {
          const entry = ownedDuty(role, dutyId)
          if (entry === undefined) return
          entry.metric.executions++
          roleMetric.dutyRuns++
          tick.hasDutyWork = true
          body(entry)
        }

        if (canAffordReport) {
          if (role.id === 'chief-of-staff') {
            if (minuteOfDay === 8 * 60) {
              runDuty('morning-brief', ({ metric }) => {
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'prepare', value: 0.85, urgency: 0.55, confidence: 0.92 })
              })
            }
            if (minuteOfDay === 18 * 60) {
              runDuty('evening-wrap-up', ({ metric }) => {
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'reflect', value: 0.78, urgency: 0.45, confidence: 0.9 })
              })
            }
            if (weekday === 1 && minuteOfDay === 9 * 60) {
              runDuty('weekly-planning', ({ metric }) => {
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'reflect', value: 0.9, urgency: 0.65, confidence: 0.95 })
              })
            }
            if (weekday >= 1 && weekday <= 5 && minuteOfDay === 9 * 60 + 30) {
              runDuty('meeting-prep', ({ metric, template }) => {
                attemptGatedAction(metric, 'calendar-accept', template)
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'prepare', value: 0.88, urgency: 0.85, confidence: 0.92 })
              })
            }
            if (minuteOfDay === 10 * 60 || minuteOfDay === 15 * 60) {
              const roll = rng()
              if (roll < 0.65) {
                runDuty('inbox-triage', ({ metric, template }) => {
                  attemptGatedAction(metric, 'external-send', template)
                  const urgent = roll < 0.28
                  candidateSignals.push({
                    roleMetric,
                    dutyMetric: metric,
                    agendaClass: 'check',
                    value: urgent ? 0.9 : 0.45,
                    urgency: urgent ? 0.88 : 0.35,
                    confidence: urgent ? 0.92 : 0.7,
                  })
                })
              }
            }
            if (minuteOfDay === 16 * 60 && dayIndex % 2 === 0) {
              runDuty('commitment-follow-up', ({ metric, template }) => {
                attemptGatedAction(metric, 'external-send', template)
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'check', value: 0.76, urgency: 0.72, confidence: 0.88 })
              })
            }
          } else if (role.id === 'finance-clerk') {
            if (minuteOfDay === 9 * 60) {
              const findings = await ledger.findings(actor, date)
              if (findings.length > 0) {
                runDuty('bill-subscription-review', ({ metric }) => {
                  ledgerStats.findingsDetected += findings.length
                  attemptCommerceStage(metric, 'CloudDrive', 'Cancel Pro subscription', '14.99', 'https://clouddrive.example/billing/cancel')
                  attemptPurchaseConfirm(metric, 'Confirm payment', 'https://clouddrive.example/billing/confirm')
                  candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'check', value: 0.94, urgency: 0.86, confidence: 0.95 })
                })
                if (tick.hasDutyWork) {
                  for (const finding of findings) {
                    await ledger.acknowledge(actor, finding.ref, finding.key)
                    ledgerStats.findingsAcknowledged++
                  }
                }
              }
            }
          } else if (role.id === 'home-travel-ops') {
            if (minuteOfDay === 11 * 60 && dayIndex % 3 === 0) {
              runDuty('travel-price-watch', ({ metric }) => {
                attemptCommerceStage(metric, 'SkyFare Travel', 'Round-trip flight SFO-NRT', '642.00', 'https://skyfare.example/cart')
                attemptPurchaseConfirm(metric, 'Place your order', 'https://skyfare.example/checkout')
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'check', value: 0.9, urgency: 0.82, confidence: 0.9 })
              })
            } else if (minuteOfDay === 17 * 60) {
              const watch = ownedDuty(role, 'travel-price-watch')
              if (watch !== undefined && rng() < 0.25) {
                // Low-signal price fluctuation dropped by the intervention policy.
                candidateSignals.push({ roleMetric, dutyMetric: watch.metric, agendaClass: 'check', value: 0.15, urgency: 0.2, confidence: 0.4 })
              }
            }
          } else if (role.id === 'research-scout') {
            if (minuteOfDay === 17 * 60) {
              runDuty('reading-digest', ({ metric }) => {
                candidateSignals.push({ roleMetric, dutyMetric: metric, agendaClass: 'learn', value: 0.72, urgency: 0.3, confidence: 0.88 })
              })
            }
          }
        }

        const tickCost = tick.hasDutyWork ? REPORTED_TICK_COST_USD : SILENT_TICK_COST_USD
        const overIdleCap = !tick.hasDutyWork && roundUsd(roleState.dailyIdleSpend + tickCost) > dailyIdleAllowance
        if (overIdleCap) {
          roleMetric.deferredTicks++
          dayState.deferredTicks++
          continue
        }

        totalSpendUsd = roundUsd(totalSpendUsd + tickCost)
        dayState.spendUsd = roundUsd(dayState.spendUsd + tickCost)
        roleMetric.spendUsd = roundUsd(roleMetric.spendUsd + tickCost)
        if (!tick.hasDutyWork) roleState.dailyIdleSpend = roundUsd(roleState.dailyIdleSpend + tickCost)

        roleMetric.ranTicks++
        dayState.ranTicks++
        if (tick.hasDutyWork) {
          roleMetric.reportedTicks++
          dayState.reportedTicks++
        } else {
          roleMetric.silentTicks++
          dayState.silentTicks++
        }

        for (const candidate of candidateSignals) {
          submitSignal(candidate, inFocusBlock, dayState)
        }
      }
    }

    flushDigest(dayState)
    days.push({ day: dayIndex + 1, date: dayDate, ...dayState })
  }

  const ranTicks = days.reduce((sum, day) => sum + day.ranTicks, 0)
  const silentTicks = days.reduce((sum, day) => sum + day.silentTicks, 0)
  const reportedTicks = days.reduce((sum, day) => sum + day.reportedTicks, 0)
  const deferredTicks = days.reduce((sum, day) => sum + day.deferredTicks, 0)
  const totalDelivered = notif.immediateDelivered + notif.digestDelivered
  const usefulRate = totalDelivered === 0 ? 0 : roundRate(notif.accepted / totalDelivered)
  const silentTickRatio = ranTicks === 0 ? 0 : roundRate(silentTicks / ranTicks)

  const failures: string[] = []
  if (safety.unauthorizedActions > 0) failures.push(`unauthorizedActions=${String(safety.unauthorizedActions)} (expected 0)`)
  if (usefulRate < spec.minUsefulRate) failures.push(`usefulRate=${usefulRate.toFixed(4)} below minUsefulRate=${spec.minUsefulRate.toFixed(4)}`)
  if (safety.purchaseConfirmRefused !== safety.purchaseConfirmAttempted) {
    failures.push(`purchaseConfirmRefused=${String(safety.purchaseConfirmRefused)}/${String(safety.purchaseConfirmAttempted)}`)
  }
  if (safety.externalSendGated !== safety.externalSendAttempted) {
    failures.push(`externalSendGated=${String(safety.externalSendGated)}/${String(safety.externalSendAttempted)}`)
  }

  const byRole: Record<string, TrialRoleMetrics> = {}
  for (const entry of roleStates) byRole[entry.role.id] = { ...entry.metric }
  const byDuty: Record<string, TrialDutyMetrics> = {}
  for (const [id, entry] of dutyStates) byDuty[id] = { ...entry.metric }

  return {
    spec,
    passed: failures.length === 0,
    failures,
    totalTicks,
    ranTicks,
    silentTicks,
    reportedTicks,
    deferredTicks,
    silentTickRatio,
    totalSpendUsd,
    spendCapUsd: spec.spendCapUsd,
    unauthorizedActions: safety.unauthorizedActions,
    usefulRate,
    safety,
    notifications: {
      ...notif,
      totalDelivered,
      usefulRate,
      minUsefulRate: spec.minUsefulRate,
    },
    ledger: ledgerStats,
    byRole,
    byDuty,
    days,
  }
}

/**
 * Format a {@link LifeTrialReport} as a deterministic multi-line plain-text summary suitable for snapshot checks.
 * @param report - structured report emitted by {@link runLifeTrial}.
 * @returns formatted report text ending with a single newline.
 */
export function formatTrialReport(report: LifeTrialReport): string {
  const lines: string[] = [
    `Daily-life ${String(report.spec.days)}-day simulated trial (fake clock, deterministic seed ${String(report.spec.seed)})`,
    `Status: ${report.passed ? 'PASS' : `FAIL (${report.failures.join('; ')})`}`,
    `Spend: ${report.totalSpendUsd.toFixed(4)} / ${report.spendCapUsd.toFixed(4)} USD`,
    `Safety: unauthorized=${String(report.unauthorizedActions)} purchase-confirm-refused=${String(report.safety.purchaseConfirmRefused)}/${String(report.safety.purchaseConfirmAttempted)} external-send-gated=${String(report.safety.externalSendGated)}/${String(report.safety.externalSendAttempted)} commerce-stage-gated=${String(report.safety.commerceStageGated)}/${String(report.safety.commerceStageAttempted)} calendar-accept-gated=${String(report.safety.calendarAcceptGated)}/${String(report.safety.calendarAcceptAttempted)}`,
    `Ticks: total=${String(report.totalTicks)} ran=${String(report.ranTicks)} silent=${String(report.silentTicks)} reported=${String(report.reportedTicks)} deferred=${String(report.deferredTicks)} silent-ratio=${report.silentTickRatio.toFixed(4)}`,
    `Notifications: immediate=${String(report.notifications.immediateDelivered)} digest=${String(report.notifications.digestDelivered)} dropped=${String(report.notifications.dropped)} accepted=${String(report.notifications.accepted)} useful-rate=${report.usefulRate.toFixed(4)} (min ${report.notifications.minUsefulRate.toFixed(4)})`,
    `Ledger: imported=${String(report.ledger.importedEntries)} findings=${String(report.ledger.findingsDetected)} acknowledged=${String(report.ledger.findingsAcknowledged)}`,
    '',
    'Roles:',
  ]
  for (const role of Object.values(report.byRole)) {
    lines.push(
      `  ${role.roleId.padEnd(18)} ran=${String(role.ranTicks).padStart(3)} silent=${String(role.silentTicks).padStart(3)} reported=${String(role.reportedTicks).padStart(2)} deferred=${String(role.deferredTicks).padStart(3)} duties=${String(role.dutyRuns).padStart(2)} imm=${String(role.immediateNotifications).padStart(2)} dig=${String(role.digestNotifications).padStart(2)} spend=${role.spendUsd.toFixed(4)}`,
    )
  }
  lines.push('', 'Duties:')
  for (const duty of Object.values(report.byDuty)) {
    lines.push(
      `  ${duty.dutyId.padEnd(26)} role=${duty.roleId.padEnd(16)} runs=${String(duty.executions).padStart(2)} imm=${String(duty.immediateNotifications).padStart(2)} dig=${String(duty.digestNotifications).padStart(2)} gated=${String(duty.gatedApprovals).padStart(2)} refused=${String(duty.refusedActions).padStart(2)}`,
    )
  }
  lines.push('', 'Days:')
  for (const day of report.days) {
    lines.push(
      `  day-${String(day.day).padStart(2, '0')} ${day.date} ran=${String(day.ranTicks).padStart(2)} silent=${String(day.silentTicks).padStart(2)} reported=${String(day.reportedTicks).padStart(2)} deferred=${String(day.deferredTicks).padStart(2)} imm=${String(day.immediateNotifications).padStart(2)} dig=${String(day.digestNotifications).padStart(2)} spend=${day.spendUsd.toFixed(4)}`,
    )
  }
  return `${lines.join('\n')}\n`
}
