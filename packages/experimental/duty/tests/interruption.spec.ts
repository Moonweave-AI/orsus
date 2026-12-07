import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  digestEntrySchema, storedFeedbackSchema,
  FeedbackItemId, InterruptionError, InterruptionGate, assertInterruptionConfig, assertInterruptionSignal,
  createBriefRoutine, createdAtFromResidents, feedbackKey, interruptionConfigForDuty, interruptionConfigSchema,
  interruptionCost, interruptionDomainSpec, interruptionScore, learnThreshold, localTime, localTimePassed,
  nextLocalOccurrence, renderBrief, resolveHumanSettings, verdictFromRating,
  type DigestEntry, type HumanInterruptionOverrides, type InterruptionConfig, type InterruptionItem,
  type InterruptionSignal, type InterruptionVerdict,
} from '../src/index.ts'

const DAY = 86_400_000
const START = new Date('2026-11-10T10:00:00.000Z')
const CONFIG: InterruptionConfig = interruptionConfigSchema({})
const OLD = ResidentId('old-resident')
const NEW = ResidentId('new-resident')
const STRONG: InterruptionSignal = { value: 1, urgency: 1, confidence: 1 }
const WEAK: InterruptionSignal = { value: 0.3, urgency: 0.5, confidence: 0.5 }

function scored(verdict: InterruptionVerdict): { score: number; threshold: number } {
  if (!('score' in verdict)) throw new Error(`expected a scored verdict, got ${verdict.reason}`)
  return verdict
}

function item(over: Partial<InterruptionItem> = {}): InterruptionItem {
  return {
    kind: 'draft', to: ['alice'], from: { kind: 'agent', resident: OLD }, title: 'Report', body: 'Body text', ...over,
  }
}

async function setup(options: {
  config?: Partial<InterruptionConfig>
  overrides?: Record<string, HumanInterruptionOverrides>
  post?: (item: InterruptionItem) => Promise<void>
  /** When false, the check has no settings source and uses configured defaults. */
  settings?: false
} = {}) {
  const ctx = new Context()
  const clock = createFakeClock(START)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const domain = await ctx.storageDomain.open(interruptionDomainSpec)
  const posted: InterruptionItem[] = []
  const post = vi.fn(options.post ?? (async (posted1: InterruptionItem) => { posted.push(posted1) }))
  const created = new Map([[OLD, START.getTime() - 30 * DAY], [NEW, START.getTime() - DAY]])
  const gate = new InterruptionGate({
    clock, domain, config: { ...CONFIG, ...options.config },
    settings: options.settings === false ? undefined : { overrides: human => options.overrides?.[human] },
    residentCreatedAt: resident => created.get(resident),
    post,
  })
  return { ctx, clock, domain, gate, posted, post }
}

describe('interruption scoring and settings', () => {
  it('validates defaults and cross-field constraints', () => {
    expect(assertInterruptionConfig(CONFIG)).toBe(CONFIG)
    const bad = (over: Partial<InterruptionConfig>, text: string) => {
      expect(() => assertInterruptionConfig({ ...CONFIG, ...over })).toThrow(text)
    }
    bad({ thresholdMin: 0.9 }, 'thresholdMin exceeds')
    bad({ baseThreshold: 0.01 }, 'baseThreshold lies outside')
    bad({ baseThreshold: 0.95 }, 'baseThreshold lies outside')
    bad({ timeZone: 'Mars/Base' }, 'canonical IANA')
    bad({ digestTime: '9:00' }, 'not HH:MM')
    bad({ digestTime: '24:00' }, 'not HH:MM')
    bad({ workHoursStart: 18 }, 'working hours')
    bad({ workHoursEnd: 25 }, 'working hours')
    bad({ workHoursStart: 1.5 }, 'working hours')
    bad({ workHoursEnd: 18.5 }, 'working hours')
    bad({ workHoursStart: -1 }, 'working hours')
    bad({ offHoursCost: -1 }, 'costs')
    bad({ sentCost: Number.NaN }, 'costs')
  })

  it('merges overrides over defaults', () => {
    expect(resolveHumanSettings({ timeZone: 'Asia/Tokyo', sentCost: 0.1 }, CONFIG)).toMatchObject({
      timeZone: 'Asia/Tokyo', sentCost: 0.1, digestTime: '09:00', offHoursCost: 0.3,
    })
    expect(resolveHumanSettings({
      timeZone: 'Asia/Tokyo', digestTime: '08:15', workHoursStart: 8, workHoursEnd: 20, offHoursCost: 0.5, sentCost: 0.2,
    }, CONFIG)).toEqual({
      timeZone: 'Asia/Tokyo', digestTime: '08:15', workHoursStart: 8, workHoursEnd: 20, offHoursCost: 0.5, sentCost: 0.2,
    })
    expect(() => resolveHumanSettings({ timeZone: 'asia/tokyo' }, CONFIG)).toThrow(InterruptionError)
  })

  it('computes cost and score', () => {
    const settings = resolveHumanSettings(undefined, CONFIG)
    expect(interruptionCost(settings, 12, 0)).toBe(0)
    expect(interruptionCost(settings, 8, 0)).toBeCloseTo(0.3)
    expect(interruptionCost(settings, 18, 2)).toBeCloseTo(0.38)
    expect(interruptionCost(settings, 9, 1)).toBeCloseTo(0.04)
    expect(interruptionScore({ value: 0.8, urgency: 0.5, confidence: 0.5 }, 0.1)).toBeCloseTo(0.1)
  })

  it('rejects signals outside [0, 1]', () => {
    expect(assertInterruptionSignal(STRONG)).toBe(STRONG)
    for (const field of ['value', 'urgency', 'confidence'] as const) {
      for (const bad of [-0.1, 1.1, Number.NaN]) {
        expect(() => assertInterruptionSignal({ ...STRONG, [field]: bad })).toThrow(`signal ${field}`)
      }
    }
  })

  it('reads local time and finds the next occurrence across zones and DST', () => {
    const at = Date.parse('2026-11-10T23:30:00Z')
    expect(localTime(at, 'Asia/Tokyo')).toMatchObject({ day: '2026-11-11', hour: 8, minute: 30 })
    expect(localTime(Date.parse('2026-11-10T00:00:00Z'), 'UTC')).toMatchObject({ hour: 0, day: '2026-11-10' })
    expect(new Date(nextLocalOccurrence(at, 'Asia/Tokyo', '09:00')).toISOString()).toBe('2026-11-11T00:00:00.000Z')
    expect(new Date(nextLocalOccurrence(at, 'Asia/Tokyo', '08:30')).toISOString()).toBe('2026-11-11T23:30:00.000Z')
    expect(new Date(nextLocalOccurrence(Date.parse('2026-11-01T04:00:00Z'), 'America/New_York', '09:00')).toISOString())
      .toBe('2026-11-01T14:00:00.000Z')
    expect(new Date(nextLocalOccurrence(Date.parse('2026-03-08T12:00:00Z'), 'America/New_York', '09:00')).toISOString())
      .toBe('2026-03-08T13:00:00.000Z')
    expect(new Date(nextLocalOccurrence(Date.parse('2026-03-07T15:00:00Z'), 'America/New_York', '09:00')).toISOString())
      .toBe('2026-03-08T13:00:00.000Z')
    expect(localTimePassed(at, 'Asia/Tokyo', '08:30')).toBe(true)
    expect(localTimePassed(at, 'Asia/Tokyo', '08:31')).toBe(false)
  })

  it('moves the threshold by at most one step and stays within bounds', () => {
    const bounds = { thresholdMin: 0.05, thresholdMax: 0.8, thresholdStep: 0.1 }
    expect(learnThreshold(0.3, [], bounds)).toBe(0.3)
    expect(learnThreshold(0.3, ['not-useful', 'too-frequent'], bounds)).toBeCloseTo(0.4)
    expect(learnThreshold(0.3, ['useful', 'useful'], bounds)).toBeCloseTo(0.2)
    expect(learnThreshold(0.3, ['useful', 'not-useful'], bounds)).toBeCloseTo(0.3)
    expect(learnThreshold(0.3, ['useful', 'useful', 'not-useful'], bounds)).toBeCloseTo(0.3 - 0.1 / 3)
    expect(learnThreshold(0.78, ['too-frequent'], bounds)).toBe(0.8)
    expect(learnThreshold(0.07, ['useful'], bounds)).toBe(0.05)
  })

  it('maps message-feedback ratings to verdicts', () => {
    expect(verdictFromRating('positive')).toBe('useful')
    expect(verdictFromRating('negative')).toBe('not-useful')
  })

  it('copies digestOnlyDays from the duty plugin, including zero', () => {
    expect(interruptionConfigForDuty({ digestOnlyDays: 0 }).digestOnlyDays).toBe(0)
    expect(interruptionConfigForDuty({ digestOnlyDays: 4 }, { sentCost: 0.2 }).digestOnlyDays).toBe(4)
    expect(interruptionConfigForDuty({ digestOnlyDays: 9 }, { digestOnlyDays: 0 })).toMatchObject({ digestOnlyDays: 0 })
    expect(() => interruptionConfigForDuty({ digestOnlyDays: 14 }, { thresholdMin: 0.9 })).toThrow('thresholdMin exceeds')
  })

  it('reads creation time from a resident registry', () => {
    const lookup = createdAtFromResidents({
      get: id => (id === OLD ? { createdAt: 5 } : undefined),
    })
    expect(lookup(OLD)).toBe(5)
    expect(lookup(NEW)).toBeUndefined()
  })
})

describe('interruption gate', () => {
  it('exempts approvals and items from humans, and requires a signal for a brief', async () => {
    const { gate } = await setup()
    const exempt = { action: 'send', reason: 'exempt' }
    expect(gate.evaluate(item({ kind: 'approval', from: { kind: 'agent', resident: NEW } }), 'alice', undefined)).toEqual(exempt)
    expect(gate.evaluate(item({ from: { kind: 'human', principal: 'bob' } }), 'alice', undefined)).toEqual(exempt)
    expect(() => gate.evaluate(item({ kind: 'brief' }), 'alice', undefined)).toThrow('signal is required')
  })

  it('holds a new resident brief and scores an established resident brief', async () => {
    const { gate, posted } = await setup()
    const held = await gate.submit(item({ kind: 'brief', from: { kind: 'agent', resident: NEW } }), STRONG)
    expect(held.digested).toEqual(['alice'])
    expect(held.verdicts.alice).toEqual({ action: 'digest', reason: 'new-resident', score: 1, threshold: 0.25 })
    expect(posted).toEqual([])
    const approval = await gate.submit(item({ kind: 'approval', from: { kind: 'agent', resident: NEW } }))
    expect(approval.sent).toEqual(['alice'])
    expect(approval.verdicts.alice).toEqual({ action: 'send', reason: 'exempt' })
    const low = await gate.submit(item({ kind: 'brief' }), WEAK)
    expect(low.digested).toEqual(['alice'])
    expect(low.verdicts.alice).toMatchObject({ action: 'digest', reason: 'below-threshold' })
    const high = await gate.submit(item({ kind: 'brief', title: 'now' }), STRONG)
    expect(high.sent).toEqual(['alice'])
    expect(high.verdicts.alice).toMatchObject({ action: 'send', reason: 'above-threshold' })
    expect(posted).toHaveLength(2)
  })

  it('lets a resident send once digestOnlyDays have passed', async () => {
    const { gate, clock } = await setup({ config: { digestOnlyDays: 2 } })
    const from = { kind: 'agent', resident: NEW } as const
    expect((await gate.submit(item({ from }), STRONG)).digested).toEqual(['alice'])
    await clock.advance(DAY / 2)
    expect(gate.evaluate(item({ from }), 'alice', STRONG).reason).toBe('new-resident')
    await clock.advance(DAY / 2)
    expect(gate.evaluate(item({ from }), 'alice', STRONG).action).toBe('send')
  })

  it('fails loudly for unknown residents and bad signals', async () => {
    const { gate } = await setup()
    expect(() => gate.evaluate(item({ from: { kind: 'agent', resident: ResidentId('ghost') } }), 'alice', STRONG))
      .toThrow(expect.objectContaining({ code: 'INTERRUPTION_RESIDENT_UNKNOWN', resident: 'ghost' }))
    expect(() => gate.evaluate(item(), 'alice', undefined)).toThrow(expect.objectContaining({ code: 'INTERRUPTION_SIGNAL_INVALID' }))
    expect(() => gate.evaluate(item({ from: { kind: 'agent', resident: NEW } }), 'alice', undefined)).toThrow('signal is required')
    expect(() => gate.evaluate(item({ from: { kind: 'agent', resident: NEW } }), 'alice', { ...STRONG, urgency: 2 }))
      .toThrow('signal urgency')
    expect(() => gate.evaluate(item(), 'alice', { ...STRONG, value: 2 })).toThrow('signal value')
    await expect(gate.submit(item({ to: [] }), STRONG)).rejects.toMatchObject({ code: 'INTERRUPTION_ITEM_INVALID' })
  })

  it('compares the score with the threshold, with off-hours and sent-today costs', async () => {
    const { gate, clock, posted } = await setup({ config: { baseThreshold: 0.35, offHoursCost: 0.3, sentCost: 0.1 } })
    // 10:00 UTC is inside working hours: 0.4 - 0 >= 0.3.
    const between: InterruptionSignal = { value: 0.8, urgency: 0.5, confidence: 1 }
    expect((await gate.submit(item(), between)).verdicts.alice).toMatchObject({
      action: 'send', reason: 'above-threshold', threshold: 0.35,
    })
    expect(gate.evaluate(item(), 'alice', between)).toMatchObject({ action: 'digest', reason: 'below-threshold' })
    expect(scored(gate.evaluate(item(), 'alice', between)).score).toBeCloseTo(0.3)
    expect(scored(gate.evaluate(item(), 'alice', between)).threshold).toBe(0.35)
    await clock.advance(10 * 3_600_000)
    const late = gate.evaluate(item(), 'alice', STRONG)
    expect(late.action).toBe('send')
    expect(scored(late).score).toBeCloseTo(0.6)
    expect(posted).toHaveLength(1)
    await clock.advance(14 * 3_600_000)
    expect(gate.evaluate(item(), 'alice', between)).toMatchObject({ action: 'send' })
  })

  it('splits recipients, dedupes them, and buffers the held copies', async () => {
    const { gate, posted, clock } = await setup({
      overrides: { bob: { workHoursStart: 20, workHoursEnd: 24, offHoursCost: 0.9 } },
    })
    const outcome = await gate.submit(
      item({ to: ['alice', 'bob', 'alice'], title: 'Split', body: '  multi\nline ' }),
      { value: 1, urgency: 1, confidence: 0.5 },
    )
    expect(outcome.sent).toEqual(['alice'])
    expect(outcome.digested).toEqual(['bob'])
    expect(posted).toEqual([expect.objectContaining({ to: ['alice'], title: 'Split' })])
    expect(gate.pending('bob')).toEqual([expect.objectContaining({
      human: 'bob', resident: OLD, kind: 'draft', title: 'Split', score: expect.any(Number) as number, bufferedAt: clock.now().getTime(),
    })])
    expect(gate.pending('alice')).toEqual([])
    expect(gate.stateOf('alice')).toMatchObject({ sentCount: 1, sentDay: '2026-11-10' })
  })

  it('counts sends per local day and keeps counting from the stored state', async () => {
    const { gate, clock, domain } = await setup({ overrides: { alice: { timeZone: 'Asia/Tokyo' } } })
    await gate.submit(item(), STRONG)
    await gate.submit(item(), STRONG)
    expect(gate.stateOf('alice').sentCount).toBe(2)
    await clock.advance(15 * 3_600_000)
    // 01:00 UTC is 10:00 the next day in Tokyo.
    await gate.submit(item(), STRONG)
    expect(domain.table('human_state').get('alice')).toMatchObject({ sentDay: '2026-11-11', sentCount: 1 })
  })

  it('does not count or buffer when the inbox refuses the post', async () => {
    const { gate } = await setup({ post: () => Promise.reject(new Error('inbox down')) })
    await expect(gate.submit(item({ to: ['alice', 'bob'] }), STRONG)).rejects.toThrow('inbox down')
    expect(gate.stateOf('alice').sentCount).toBe(0)
    expect(gate.pending('bob')).toEqual([])
  })

  it('rebuilds a missing state when the sent count is recorded', async () => {
    const holder: { domain?: Awaited<ReturnType<typeof setup>>['domain'] } = {}
    const { gate, domain } = await setup({ post: async () => { await holder.domain?.table('human_state').delete('alice') } })
    holder.domain = domain
    await gate.submit(item(), STRONG)
    expect(gate.stateOf('alice').sentCount).toBe(1)
  })

  it('learns weekly from stored feedback and consumes it', async () => {
    const { gate, clock, domain } = await setup({ config: { thresholdStep: 0.1 } })
    expect(gate.stateOf('alice').threshold).toBe(0.25)
    await gate.learn('alice')
    await gate.recordFeedback({ item: FeedbackItemId('i1'), human: 'alice', verdict: 'too-frequent' })
    await gate.recordFeedback({ item: FeedbackItemId('i2'), human: 'alice', verdict: 'useful' })
    await gate.recordFeedback({ item: FeedbackItemId('i2'), human: 'alice', verdict: 'not-useful' })
    await gate.recordFeedback({ item: FeedbackItemId('i3'), human: 'bob', verdict: 'useful' })
    await gate.recordFeedback({ item: FeedbackItemId('i4'), human: 'alice', verdict: 'useful', at: clock.now().getTime() + 30 * DAY })
    await clock.advance(6 * DAY)
    expect((await gate.learn('alice')).threshold).toBe(0.25)
    expect(domain.table('feedback').size).toBe(4)
    await clock.advance(DAY)
    expect((await gate.learn('alice')).threshold).toBeCloseTo(0.35)
    expect(gate.stateOf('alice').adjustedAt).toBe(clock.now().getTime())
    expect([...domain.table('feedback').keys()].sort()).toEqual([
      feedbackKey('alice', FeedbackItemId('i4')), feedbackKey('bob', FeedbackItemId('i3')),
    ].sort())
    await clock.advance(7 * DAY)
    expect((await gate.learn('bob')).threshold).toBeCloseTo(0.25)
    expect((await gate.learn('alice')).threshold).toBeCloseTo(0.35)
  })

  it('applies a due learning step before scoring a submitted item', async () => {
    const { gate, clock } = await setup({ config: { thresholdStep: 0.2, baseThreshold: 0.3 } })
    await gate.submit(item({ from: { kind: 'human', principal: 'z' } }))
    await gate.recordFeedback({ item: FeedbackItemId('i1'), human: 'alice', verdict: 'not-useful' })
    await gate.learn('alice')
    await clock.advance(8 * DAY)
    const signal: InterruptionSignal = { value: 1, urgency: 1, confidence: 0.4 }
    const outcome = await gate.submit(item(), signal)
    expect(outcome.verdicts.alice).toMatchObject({ action: 'digest', threshold: expect.closeTo(0.5, 5) as number })
  })

  it('uses configured defaults when no settings source is bound', async () => {
    const { gate } = await setup({ settings: false })
    expect(gate.settingsOf('alice')).toMatchObject({ timeZone: 'UTC', digestTime: '09:00', sentCost: 0.04 })
  })

  it('stores message-feedback ratings against inbox items', async () => {
    const { gate, domain, clock } = await setup()
    await gate.recordRating({ item: FeedbackItemId('i1'), human: 'alice', rating: 'positive' })
    await gate.recordRating({ item: FeedbackItemId('i2'), human: 'alice', rating: 'negative', at: 5 })
    expect(domain.table('feedback').get(feedbackKey('alice', FeedbackItemId('i1')))).toMatchObject({
      verdict: 'useful', at: clock.now().getTime(),
    })
    expect(domain.table('feedback').get(feedbackKey('alice', FeedbackItemId('i2')))).toMatchObject({
      verdict: 'not-useful', at: 5,
    })
  })

  it('applies one learning step when two calls overlap', async () => {
    const { gate, clock } = await setup({ config: { thresholdStep: 0.1 } })
    await gate.learn('alice')
    await gate.recordFeedback({ item: FeedbackItemId('i1'), human: 'alice', verdict: 'not-useful' })
    await clock.advance(7 * DAY)
    const [first, second] = await Promise.all([gate.learn('alice'), gate.learn('alice')])
    expect(first.threshold).toBeCloseTo(0.35)
    expect(second.threshold).toBeCloseTo(0.35)
    expect(gate.stateOf('alice').threshold).toBeCloseTo(0.35)
  })

  it('leaves held entries that belong to another human in place', async () => {
    const { gate } = await setup({ config: { baseThreshold: 0.9, thresholdMax: 0.95 } })
    await gate.submit(item({ to: ['bob'] }), WEAK)
    const bob = gate.pending('bob')[0]
    expect(bob).toBeDefined()
    await gate.completeBrief('alice', [bob === undefined ? 'missing' : bob.id, 'absent'], '2026-11-10')
    expect(gate.pending('bob')).toEqual(bob === undefined ? [] : [bob])
    expect(gate.stateOf('alice').lastBriefDay).toBe('2026-11-10')
  })

  it('orders held entries by score, age, then id and clears only the listed ones', async () => {
    const { gate, clock } = await setup({
      overrides: { alice: { offHoursCost: 0, workHoursStart: 0, workHoursEnd: 24 } },
      config: { baseThreshold: 0.8, thresholdMax: 0.9 },
    })
    await gate.submit(item({ title: 'low' }), { value: 0.1, urgency: 1, confidence: 1 })
    await gate.submit(item({ title: 'high' }), { value: 0.5, urgency: 1, confidence: 1 })
    await clock.advance(1000)
    await gate.submit(item({ title: 'high-later' }), { value: 0.5, urgency: 1, confidence: 1 })
    const titles = (entries: readonly DigestEntry[]) => entries.map(entry => entry.title)
    expect(titles(gate.pending('alice'))).toEqual(['high', 'high-later', 'low'])
    // Zero sentCost keeps both equal-score entries on the same score; same-time ties fall back to the id.
    await gate.submit(item({ title: 'tie-a' }), { value: 0.2, urgency: 1, confidence: 1 })
    await gate.submit(item({ title: 'tie-b' }), { value: 0.2, urgency: 1, confidence: 1 })
    const ties = gate.pending('alice').filter(entry => entry.title.startsWith('tie'))
    expect(ties.map(entry => entry.id)).toEqual([...ties.map(entry => entry.id)].sort((a, b) => a.localeCompare(b)))
    const [first, ...rest] = gate.pending('alice')
    await gate.completeBrief('alice', first === undefined ? [] : [first.id], '2026-11-10')
    expect(gate.pending('alice')).toEqual(rest)
    expect(gate.stateOf('alice').lastBriefDay).toBe('2026-11-10')
    await gate.completeBrief('carol', [], '2026-11-10')
    expect(gate.stateOf('carol').lastBriefDay).toBe('2026-11-10')
  })
})

describe('interruption storage schemas', () => {
  it('brand ids when parsing stored rows', () => {
    expect(digestEntrySchema.parse({
      id: 'e', human: 'alice', resident: 'r', kind: 'draft', title: 't', body: 'b', score: -0.1, bufferedAt: 1,
    }).resident).toBe('r')
    expect(storedFeedbackSchema.parse({ item: 'i', human: 'alice', verdict: 'useful', at: 1 }).item).toBe('i')
  })
})

describe('brief routine', () => {
  function entry(over: Partial<DigestEntry> = {}): DigestEntry {
    return { id: 'e1', human: 'alice', resident: OLD, kind: 'draft', title: 'T', body: 'hello   world', score: 0.5, bufferedAt: 0, ...over }
  }
  const limits = { briefMaxEntries: 2, briefExcerptChars: 8 }

  it('renders a bounded brief', () => {
    expect(renderBrief('alice', NEW, '2026-11-10', [entry()], limits)).toEqual({
      kind: 'brief', to: ['alice'], from: { kind: 'agent', resident: NEW }, title: 'Brief for 2026-11-10: 1 held item',
      body: '- T (draft from old-resident, score 0.50): hello wo', basis: { trigger: 'brief:alice:2026-11-10' }, section: 'brief',
    })
    const many = renderBrief('alice', NEW, 'd', [entry(), entry({ body: '' }), entry({ id: 'e3' })], limits)
    expect(many.title).toBe('Brief for d: 3 held items')
    expect(many.body.split('\n')).toEqual([
      '- T (draft from old-resident, score 0.50): hello wo',
      '- T (draft from old-resident, score 0.50)',
      '- and 1 more held items',
    ])
  })

  async function routineSetup(options: Parameters<typeof setup>[0] & { author?: ResidentId | undefined; humans?: string[] } = {}) {
    const base = await setup({
      config: { digestTime: '10:30', ...options.config },
      ...(options.overrides === undefined ? {} : { overrides: options.overrides }),
      ...(options.post === undefined ? {} : { post: options.post }),
      ...(options.settings === undefined ? {} : { settings: options.settings }),
    })
    const briefs: InterruptionItem[] = []
    const errors: [string, unknown][] = []
    const humans = options.humans ?? ['alice']
    const post = vi.fn(options.post ?? (async (brief: InterruptionItem) => { briefs.push(brief) }))
    const routine = createBriefRoutine({
      clock: base.clock, gate: base.gate, config: { ...CONFIG, ...options.config }, post,
      humans: () => humans,
      author: () => ('author' in options ? options.author : OLD),
      onError: (human, error) => { errors.push([human, error]) },
    })
    return { ...base, routine, briefs, errors, humans, post }
  }

  it('applies a due learning step even when the day has nothing to post', async () => {
    const { routine, gate, clock } = await routineSetup({ config: { thresholdStep: 0.1 } })
    await gate.learn('alice')
    await gate.recordFeedback({ item: FeedbackItemId('i1'), human: 'alice', verdict: 'too-frequent' })
    await clock.advance(7 * DAY)
    expect(await routine.runNow('alice')).toBe(0)
    expect(gate.stateOf('alice').threshold).toBeCloseTo(0.35)
    expect(gate.stateOf('alice').lastBriefDay).toBe('2026-11-17')
  })

  it('runs now: skips empty buffers, posts one brief, and clears it', async () => {
    const { routine, gate, briefs, post } = await routineSetup()
    expect(await routine.runNow('alice')).toBe(0)
    expect(post).not.toHaveBeenCalled()
    expect(gate.stateOf('alice').lastBriefDay).toBe('2026-11-10')
    await gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    expect(await routine.runNow('alice')).toBe(1)
    expect(briefs).toEqual([expect.objectContaining({ kind: 'brief', to: ['alice'], from: { kind: 'agent', resident: OLD } })])
    expect(gate.pending('alice')).toEqual([])
  })

  it('keeps entries when the author is missing or the inbox refuses', async () => {
    const noAuthor = await routineSetup({ author: undefined })
    await noAuthor.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    await expect(noAuthor.routine.runNow('alice')).rejects.toMatchObject({ code: 'INTERRUPTION_NO_AUTHOR' })
    expect(noAuthor.gate.pending('alice')).toHaveLength(1)
    const refusing = await routineSetup({ post: () => Promise.reject(new Error('refused')) })
    await refusing.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    await expect(refusing.routine.runNow('alice')).rejects.toThrow('refused')
    expect(refusing.gate.pending('alice')).toHaveLength(1)
  })

  it('ignores a second run while one is in flight', async () => {
    let release: () => void = () => {}
    const { routine, gate, post } = await routineSetup({ post: () => new Promise<void>((resolve) => { release = resolve }) })
    await gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    const first = routine.runNow('alice')
    await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce() })
    expect(await routine.runNow('alice')).toBe(0)
    release()
    expect(await first).toBe(1)
    expect(post).toHaveBeenCalledOnce()
  })

  it('posts at the configured local time every day', async () => {
    const { routine, gate, clock, briefs } = await routineSetup()
    await gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    routine.start()
    await clock.advance(29 * 60_000)
    expect(briefs).toHaveLength(0)
    await clock.advance(60_000)
    expect(briefs).toHaveLength(1)
    await gate.submit(item({ from: { kind: 'agent', resident: NEW }, title: 'next' }), STRONG)
    await clock.advance(DAY)
    expect(briefs.map(brief => brief.title)).toEqual(['Brief for 2026-11-10: 1 held item', 'Brief for 2026-11-11: 1 held item'])
    routine.stop()
    await clock.advance(DAY)
    expect(briefs).toHaveLength(2)
  })

  it('still posts the next day after a second start', async () => {
    const { routine, gate, clock, briefs } = await routineSetup()
    await gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    routine.start()
    routine.start()
    await clock.advance(30 * 60_000)
    expect(briefs).toHaveLength(1)
    await gate.submit(item({ from: { kind: 'agent', resident: NEW }, title: 'next' }), STRONG)
    await clock.advance(DAY)
    expect(briefs.map(brief => brief.title)).toEqual([
      'Brief for 2026-11-10: 1 held item',
      'Brief for 2026-11-11: 1 held item',
    ])
    routine.stop()
  })

  it('catches up once when the brief time passed without a brief, but not when one was sent', async () => {
    const late = await routineSetup({ config: { digestTime: '09:00' } })
    await late.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    late.routine.start()
    await late.clock.advance(1)
    await vi.waitFor(() => { expect(late.briefs).toHaveLength(1) })
    late.routine.stop()
    const done = await routineSetup({ config: { digestTime: '09:00' } })
    await done.routine.runNow('alice')
    await done.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    done.routine.start()
    await done.clock.advance(12 * 3_600_000)
    expect(done.briefs).toHaveLength(0)
    await done.clock.advance(12 * 3_600_000)
    expect(done.briefs).toHaveLength(1)
    done.routine.stop()
  })

  it('reports failures, survives a throwing sink, and keeps its schedule', async () => {
    const failing = await routineSetup({ author: undefined })
    await failing.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    failing.routine.start()
    await failing.clock.advance(30 * 60_000)
    expect(failing.errors).toEqual([['alice', expect.objectContaining({ code: 'INTERRUPTION_NO_AUTHOR' })]])
    await failing.clock.advance(DAY)
    expect(failing.errors).toHaveLength(2)
    failing.routine.stop()

    const bad = await routineSetup({ overrides: { alice: { timeZone: 'bogus' } } })
    bad.routine.start()
    expect(bad.errors).toEqual([['alice', expect.any(InterruptionError)]])
    bad.routine.stop()

    const sink = await setup({ config: { digestTime: '10:30' } })
    const throwing = createBriefRoutine({
      clock: sink.clock, gate: sink.gate, config: CONFIG, post: async () => {}, humans: () => ['alice'], author: () => undefined,
      onError: () => { throw new Error('sink failed') },
    })
    await sink.gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    throwing.start()
    await sink.clock.advance(DAY)
    throwing.stop()
  })

  it('adopts new humans on sync and ignores sync when stopped', async () => {
    const { routine, humans, clock, briefs, gate } = await routineSetup()
    routine.sync()
    routine.start()
    humans.push('bob')
    routine.sync()
    routine.sync()
    await gate.submit(item({ to: ['bob'], from: { kind: 'agent', resident: NEW } }), STRONG)
    await clock.advance(30 * 60_000)
    expect(briefs.map(brief => brief.to)).toEqual([['bob']])
    routine.stop()
    humans.push('carol')
    routine.sync()
    await clock.advance(DAY)
    expect(briefs).toHaveLength(1)
  })

  it('does not rearm after stop while a brief is in flight, and keeps running humans single', async () => {
    let release: () => void = () => {}
    const { routine, gate, clock, post } = await routineSetup({ post: () => new Promise<void>((resolve) => { release = resolve }) })
    await gate.submit(item({ from: { kind: 'agent', resident: NEW } }), STRONG)
    routine.start()
    const advancing = clock.advance(30 * 60_000)
    await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce() })
    routine.sync()
    routine.stop()
    release()
    await advancing
    await vi.waitFor(() => { expect(gate.pending('alice')).toEqual([]) })
    await clock.advance(DAY)
    expect(post).toHaveBeenCalledOnce()
  })
})
