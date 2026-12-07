import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { AdmissionDecision, DutyLedgerRecord, DutyService, TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import { TriggerEventId } from '@moonweaveai/cantilune-experimental-duty'
import type { MemoryService } from '@moonweaveai/cantilune-experimental-memory'
import type { ResidentService, ResidentThreadRecord, ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import {
  DutyId, ResidentId, TopicKey,
  type BudgetPolicy, type CharterHeartbeat, type DutySpec,
} from '@moonweaveai/cantilune-experimental-resident/types'
import { Session, SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import { createMessage, createUserMessage } from '@moonweaveai/cantilune-llm'
import { vi } from 'vitest'
import { charterDraft } from '../../resident/tests/harness.ts'
import { heartbeatDomainSpec } from '../src/schema.ts'
import { HeartbeatServiceImpl, type HeartbeatServiceOptions } from '../src/service.ts'

/** A Monday at local midnight in UTC. */
export const START = new Date('2026-12-07T00:00:00.000Z')

/** Duty that runs ticks: heartbeat trigger and a topic key that reads the hint. */
export const heartbeatDutySpec: DutySpec = {
  id: DutyId('duty-heartbeat'),
  kind: 'routine',
  triggers: [{ kind: 'heartbeat', config: {} }],
  procedure: 'Run the heartbeat checklist.',
  output: 'report-page',
  autonomy: 1,
  topicKey: { template: '{topicHint}' },
  cooldownMs: 0,
  maxActivationsPerDay: 1000,
}

export const defaultOptions: HeartbeatServiceOptions = {
  defaults: { intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', idleBudgetShare: 0.2 },
  maxAgendaItems: 12,
  contextTokenBudget: 1500,
  memoryLimit: 8,
  notesMaxChars: 2000,
  reflectAfter: '21:00',
  retentionDays: 30,
  episodeMaxChars: 4000,
  topicHint: 'heartbeat',
}

export type FakeMemory = Pick<MemoryService, 'compile' | 'latestNotes' | 'recordEpisode'>

export interface ResidentSetup {
  readonly heartbeat?: CharterHeartbeat | undefined
  readonly budget?: BudgetPolicy
  readonly duties?: readonly DutySpec[]
  readonly state?: ResidentView['state']
}

export async function createRig(options: { memory?: FakeMemory; service?: Partial<HeartbeatServiceOptions> } = {}) {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const domain = await ctx.storageDomain.open(heartbeatDomainSpec)
  const clock = createFakeClock(START)
  const views = new Map<ResidentId, ResidentView>()
  const threads = new Map<ResidentId, ResidentThreadRecord[]>()
  const pending = new Map<ResidentId, TopicKey[]>()
  const ledgerRows: DutyLedgerRecord[] = []
  const delivered: TriggerEvent[] = []
  const warn = vi.fn<(message: string, error?: unknown) => void>()
  let decide = (event: TriggerEvent): AdmissionDecision => {
    const [residentId] = event.targets ?? []
    if (residentId === undefined) throw new Error('event without target')
    return {
      decision: 'activated', eventId: event.id, residentId, dutyId: heartbeatDutySpec.id,
      topicKey: TopicKey('heartbeat'), sessionId: SessionId(`thread-${residentId}`),
    }
  }
  const residents: Pick<ResidentService, 'get' | 'list' | 'threads'> = {
    get: id => views.get(id),
    list: () => [...views.values()],
    threads: id => threads.get(id) ?? [],
  }
  const duties: Pick<DutyService, 'deliver' | 'ledger' | 'pendingTopics'> = {
    deliver: vi.fn(async (event: TriggerEvent) => {
      delivered.push(event)
      return decide(event)
    }),
    ledger: vi.fn(async () => ledgerRows),
    pendingTopics: id => pending.get(id) ?? [],
  }
  const service = new HeartbeatServiceImpl({
    clock, residents, duties, memory: options.memory, domain, logger: { warn },
  }, { ...defaultOptions, ...options.service })
  return {
    ctx, clock, service, domain, views, threads, pending, ledgerRows, delivered, warn, duties,
    setDecision(next: (event: TriggerEvent) => AdmissionDecision) { decide = next },
    addResident(id: string, setup: ResidentSetup = {}): ResidentId {
      const residentId = ResidentId(id)
      const draft = charterDraft({
        duties: setup.duties ?? [heartbeatDutySpec],
        budget: setup.budget ?? { dailyCostLimitUsd: 10, dailyTokenLimit: 1_000_000 },
        ...setup.heartbeat === undefined ? {} : { heartbeat: setup.heartbeat },
      })
      views.set(residentId, {
        id: residentId, name: id, state: setup.state ?? 'active', charterRevision: 1, createdAt: 0,
        charter: { ...draft, residentId, revision: 1 },
      })
      return residentId
    },
    async dispose() {
      await service.settled()
      await domain.close()
      await ctx.fiber.dispose()
    },
  }
}

export type Rig = Awaited<ReturnType<typeof createRig>>

/** Event the duty source would build for a beat at `now`. */
export function beatEvent(resident: ResidentId, now: Date): TriggerEvent {
  return {
    id: TriggerEventId(`heartbeat:${resident}:${now.getTime()}`),
    kind: 'heartbeat',
    origin: { source: 'heartbeat', ref: resident },
    trust: 'internal',
    dedupeKey: JSON.stringify([resident, now.getTime()]),
    occurredAt: now,
    payload: [{ type: 'text', text: 'agenda' }],
    targets: [resident],
    topicHint: 'heartbeat',
  }
}

/** A detached thread Session that records the events appended to it. */
export function threadSession(id: string): { session: Session; events: SessionEvent[] } {
  return { session: Session.create(SessionId(id)), events: [] }
}

/**
 * Append a trigger message, an assistant answer and a turn end to a thread, passing each committed event to `observe`.
 * @returns the committed events.
 */
export function runTurn(
  session: Session, observe: (event: SessionEvent) => void,
  turn: { eventIds: readonly string[]; answer?: string; reasoning?: string; reason?: 'completed' | 'aborted' },
): SessionEvent[] {
  const events: SessionEvent[] = []
  const push = (event: SessionEvent): void => { events.push(event); observe(event) }
  for (const eventId of turn.eventIds) {
    push(session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'tick' }], source: { kind: 'duty-trigger', eventId },
    }), { surfaceOp: 'append' }))
  }
  if (turn.answer !== undefined) {
    push(session.append('assistant/message', {
      turn: 1, step: 1,
      message: createMessage({ role: 'assistant', content: [...turn.reasoning === undefined ? [] : [{ type: 'reasoning' as const, text: turn.reasoning }], { type: 'text', text: turn.answer }], source: { kind: 'model', provider: 'p', model: 'm' } }),
      stream: [],
    }, { surfaceOp: 'append' }))
  }
  push(session.append('turn/end', {
    turn: 1, reason: turn.reason === 'aborted' ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' },
  }))
  return events
}

/** Run the steps of one beat as the duty source does: gate, agenda, compose, then dispatch. */
export async function beat(rig: Rig, resident: ResidentId): Promise<{ event: TriggerEvent; ran: boolean }> {
  const now = rig.clock.now()
  const event = beatEvent(resident, now)
  const verdict = await rig.service.gate(resident, now)
  if (!verdict.run) return { event, ran: false }
  const agenda = await rig.service.agenda.collect(resident, now)
  if (agenda.length === 0) {
    await rig.service.ledger.recordNoop(resident, event)
    return { event, ran: false }
  }
  const payload = await rig.service.compose(resident, agenda, now)
  await rig.service.dispatch({ ...event, payload })
  return { event, ran: true }
}
