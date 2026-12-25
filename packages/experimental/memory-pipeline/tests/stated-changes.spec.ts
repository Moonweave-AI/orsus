/** A change a person states moves the earlier value to history; every other disagreement stays an open question. */
import { describe, expect, it } from 'vitest'
import { readOpenConflicts } from '../src/conflicts.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import type { FactVersionRecord, IngestObservationRequest } from '../src/types.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

const tenant = 'stated'
const namespace = 'project:stated'
const principal = makePrincipal(tenant, [namespace])
const monday = '2026-03-02T10:00:00.000Z'
const tuesday = '2026-03-03T10:00:00.000Z'
const wednesday = '2026-03-04T10:00:00.000Z'
const friday = '2026-03-06T10:00:00.000Z'

/** What the resolver answers for a statement, with its targets named by their statements. */
interface Answer {
  readonly op: 'ADD' | 'UPDATE' | 'EXTEND' | 'INVALIDATE' | 'NOOP'
  readonly targets?: readonly string[]
  readonly effective?: string
  readonly until?: string
}

/** A pipeline whose Writer repeats each message as a claim; `changes` names the message that states a claim's change. */
function fixture(localOwner?: string) {
  const answers: Record<string, Answer> = {}
  const changes = new Map<string, string>()
  const cited: Record<string, readonly string[]> = {}
  const order = { reversed: false }
  const generate = (request: Parameters<MemoryModelPort['generateJson']>[0]): unknown => {
    if (request.task_type === 'extract_window') {
      const units = modelFixtureRows(request, 'units').map(row => String(row['text']))
      const assertions = units.map((text, index) => ({
        statement: text, valid_from: null, valid_to: answers[text]?.until ?? null,
        unit_indices: [index, ...(cited[text] ?? []).map(other => units.indexOf(other))],
        relations: [{ source: 'Kai', relation: 'lives in', target: text }],
        change_unit_index: changes.has(text) ? units.indexOf(changes.get(text) ?? '') : null,
      }))
      return { episodes: [], assertions: order.reversed ? assertions.toReversed() : assertions }
    }
    if (request.task_type !== 'reconcile_state') return undefined
    const facts = [...modelFixtureRows(request, 'existing_facts'), ...modelFixtureRows(request, 'candidates')]
    return {
      decisions: modelFixtureRows(request, 'candidates').map((candidate) => {
        const answer = answers[String(candidate['statement'])] ?? { op: 'ADD' }
        return {
          assertion_index: candidate['assertion_index'], op: answer.op, refined_statement: null,
          effective_at: answer.effective ?? null,
          target_fact_ids: (answer.targets ?? []).flatMap(target => facts.filter(fact => fact['statement'] === target)
            .map(fact => fact['fact_id'] ?? fact['staged_fact_id'])),
        }
      }),
    }
  }
  const { pipeline, storage } = createTestPipeline({
    modelOptions: { customJsonHandler: generate }, now: () => new Date(friday), localOwnerSpeaker: () => localOwner,
  })
  let turn = 0
  const say = async (content: string, over: Partial<IngestObservationRequest> = {}) => {
    turn += 1
    await pipeline.ingest(principal, {
      namespace, session_id: 'chat', source_id: 'chat', source_event_id: `turn-${String(turn)}`,
      idempotency_key: `turn-${String(turn)}`, event_time: monday, speaker_id: 'human', speaker_role: 'user', content, ...over,
    })
  }
  const flush = (session = 'chat') => pipeline.flushSession(principal, { namespace, session_id: session })
  const all = () => storage.listFacts({ tenant_id: tenant, namespaces: [namespace], include_superseded: true })
  const byStatement = async (statement: string): Promise<FactVersionRecord> => {
    const found = (await all()).filter(fact => fact.statement === statement && fact.recorded_to === null).at(-1)
    if (found === undefined) throw new Error(`No fact says ${statement}`)
    return found
  }
  const current = async () => (await all()).filter(fact => fact.recorded_to === null && fact.valid_to === null
    && fact.epistemic_status === 'supported').map(fact => fact.statement).toSorted()
  const questions = async () => (await readOpenConflicts(storage, tenant, [namespace], new Date(friday)))
    .map(({ first, second }) => [first.statement, second?.statement])
  /** A message that states a change of `target`, answered by the resolver as `answer`. */
  const change = async (
    content: string, target: readonly string[], over: Partial<IngestObservationRequest> = {}, answer: Partial<Answer> = {},
  ) => {
    answers[content] = { op: 'UPDATE', targets: target, ...answer }
    changes.set(content, content)
    await say(content, { event_time: wednesday, ...over })
  }
  return { answers, changes, cited, order, storage, say, flush, all, byStatement, current, questions, change }
}

const paris = 'Kai lives in Paris.'
const lyon = 'Kai moved to Lyon.'
const alice = { speaker_id: 'human:alice', metadata: { speaker_identity_kind: 'declared', own_text_start: 0 } } as const
const bob = { speaker_id: 'human:bob', metadata: { speaker_identity_kind: 'declared', own_text_start: 0 } } as const

/** Paris was stated on Monday and is remembered. */
async function inParis(over: Partial<IngestObservationRequest> = {}, localOwner?: string) {
  const f = fixture(localOwner)
  await f.say(paris, over)
  await f.flush(over.session_id)
  return f
}

describe('a change the person states', () => {
  it('becomes the current value and keeps the earlier one as history, without a question', async () => {
    const f = await inParis()
    await f.change(lyon, [paris])
    await f.flush()
    expect(await f.current()).toEqual([lyon])
    expect(await f.questions()).toEqual([])
    const [old, next] = [await f.byStatement(paris), await f.byStatement(lyon)]
    expect(old).toMatchObject({ epistemic_status: 'superseded', valid_from: monday, valid_to: wednesday })
    expect(next).toMatchObject({ supersedes_fact_id: old.fact_id, valid_from: wednesday, slot_key: old.slot_key })
  })

  it('is remembered when nothing was known before', async () => {
    const f = fixture()
    await f.say(paris)
    await f.change(lyon, [], {}, { op: 'ADD' })
    await f.flush()
    expect(await f.current()).toEqual([paris, lyon])
    expect(await f.questions()).toEqual([])
  })

  it('ends the earlier value when the person says it changed, not when they said so', async () => {
    const f = await inParis()
    await f.change(lyon, [paris], {}, { effective: tuesday })
    await f.flush()
    expect(await f.byStatement(paris)).toMatchObject({ valid_to: tuesday })
    expect(await f.byStatement(lyon)).toMatchObject({ valid_from: tuesday })
  })

  it('replaces a value from the same conversation window', async () => {
    const f = fixture()
    await f.say(paris)
    await f.change(lyon, [paris])
    await f.flush()
    expect(await f.current()).toEqual([lyon])
    expect(await f.questions()).toEqual([])
  })

  it('counts when an assistant repeats it, before or after the earlier value', async () => {
    const f = await inParis()
    await f.change(lyon, [paris])
    await f.say('Noted, Kai lives in Lyon now.', { speaker_id: 'agent', speaker_role: 'assistant', event_time: friday })
    f.cited[lyon] = ['Noted, Kai lives in Lyon now.']
    await f.flush()
    expect(await f.current()).toEqual([lyon, 'Noted, Kai lives in Lyon now.'])
    expect(await f.byStatement(paris)).toMatchObject({ epistemic_status: 'superseded' })
  })

  it('answers the open question about the value it changes', async () => {
    const f = await inParis()
    const nice = 'Kai lives in Nice.'
    f.answers[nice] = { op: 'UPDATE', targets: [paris] }
    await f.say(nice, { event_time: tuesday })
    await f.flush()
    expect(await f.questions()).toEqual([[paris, nice]])
    await f.change(lyon, [paris])
    await f.flush()
    expect(await f.questions()).toEqual([])
    expect(await f.current()).toEqual([lyon])
    expect(await f.byStatement(lyon)).toMatchObject({ supersedes_fact_id: (await f.byStatement(paris)).fact_id })
  })

  it.each([
    ['in the same words', lyon, 'UPDATE', [paris]],
    ['in other words', 'Kai lives in Lyon.', 'NOOP', ['Kai lives in Lyon.']],
  ] as const)('settles a question an agent opened by saving the new value %s', async (_name, saved, op, targets) => {
    const f = await inParis()
    f.answers[saved] = { op: 'UPDATE', targets: [paris] }
    await f.say(saved, { speaker_id: 'agent', speaker_role: 'assistant', session_id: 'agent', event_time: wednesday })
    await f.flush('agent')
    expect(await f.questions()).toEqual([[paris, saved]])
    await f.change(lyon, targets, {}, { op })
    await f.flush()
    expect(await f.questions()).toEqual([])
    expect(await f.current()).toEqual([lyon])
  })

  it('leaves a value that is already current as it is, and adds the message to its sources', async () => {
    const f = await inParis()
    await f.change(lyon, [paris])
    await f.flush()
    const before = await f.byStatement(lyon)
    f.answers[lyon] = { op: 'NOOP', targets: [lyon] }
    await f.say(lyon, { event_time: friday })
    await f.flush()
    const after = await f.byStatement(lyon)
    expect(after.fact_id).toBe(before.fact_id)
    expect(after.source_refs).toHaveLength(2)
  })

  it('is recognized in a chat only in the words of its author, not in the lines quoted before them', async () => {
    const line = 'Scout: Kai moved to Lyon.\n'
    const own = 'content_json: "Kai moved to Lyon."'
    const chat = (text: string) => {
      const before = `[CHAT MESSAGE]\n<room_blackboard>\n${line}</room_blackboard>\nchannel: general\n`
      return [before + text, {
        ...alice, event_time: wednesday,
        metadata: { speaker_identity_kind: 'declared', own_text_start: Array.from(before).length },
      }] as const
    }
    for (const [stated, text, expected] of [
      [line, 'content_json: "Thanks."', { current: paris, asked: [[paris, line.trim()]] }],
      [own, own, { current: own, asked: [] }],
    ] as const) {
      const f = await inParis(alice)
      for (const unit of [stated, stated.trim()]) {
        f.answers[unit] = { op: 'UPDATE', targets: [paris] }
        f.changes.set(unit, unit)
      }
      await f.say(...chat(text))
      await f.flush()
      expect(await f.questions()).toEqual(expected.asked)
      expect((await f.current()).filter(statement => statement === paris || statement === own)).toEqual([expected.current])
    }
  })

  it('counts between a chat and a prompt on this computer when the author is the local owner', async () => {
    const known = await inParis(alice, 'human:alice')
    await known.change(lyon, [paris])
    await known.flush()
    expect(await known.current()).toEqual([lyon])
    const unknown = await inParis(alice)
    await unknown.change(lyon, [paris])
    await unknown.flush()
    expect(await unknown.questions()).toEqual([[paris, lyon]])
  })

  it.each([['before', true], ['after', false]] as const)(
    'raises no question when the person also says, %s it, that the earlier value ended', async (_name, first) => {
      const f = await inParis()
      const left = 'Kai no longer lives in Paris.'
      f.answers[left] = { op: 'INVALIDATE', targets: [paris] }
      if (first) await f.say(left, { event_time: tuesday })
      await f.change(lyon, [paris])
      if (!first) await f.say(left, { event_time: friday })
      await f.flush()
      expect(await f.questions()).toEqual([])
      expect(await f.current()).toEqual([lyon])
      expect(await f.byStatement(paris)).toMatchObject({ epistemic_status: 'superseded' })
      expect(await f.byStatement(lyon)).toMatchObject({ supersedes_fact_id: (await f.byStatement(paris)).fact_id })
    })

  it('follows two changes in one conversation window', async () => {
    const f = await inParis()
    const nice = 'Kai moved on to Nice.'
    await f.change(lyon, [paris])
    await f.change(nice, [paris], { event_time: friday })
    await f.flush()
    expect(await f.current()).toEqual([nice])
    expect(await f.questions()).toEqual([])
    expect(await f.byStatement(nice)).toMatchObject({ supersedes_fact_id: (await f.byStatement(lyon)).fact_id })
  })

  it('lets the person move back to an earlier value', async () => {
    const f = await inParis()
    await f.change(lyon, [paris])
    await f.flush()
    f.answers[paris] = { op: 'UPDATE', targets: [lyon] }
    f.changes.set(paris, paris)
    await f.say(paris, { event_time: friday })
    await f.flush()
    expect(await f.current()).toEqual([paris])
    expect(await f.byStatement(lyon)).toMatchObject({ epistemic_status: 'superseded', valid_to: friday })
    expect(await f.questions()).toEqual([])
  })
})

describe('a different value that is not a change the person states', () => {
  const asks = async (f: ReturnType<typeof fixture>, session?: string) => {
    await f.flush(session)
    expect(await f.questions()).toEqual([[paris, lyon]])
    expect(await f.current()).toEqual([paris])
  }

  it('asks when the message gives another value without saying that it changed', async () => {
    const f = await inParis()
    f.answers[lyon] = { op: 'UPDATE', targets: [paris] }
    await f.say(lyon, { event_time: wednesday })
    await asks(f)
  })

  it.each([
    ['an assistant', { speaker_id: 'agent', speaker_role: 'assistant' }],
    ['a tool', { speaker_id: 'tool', speaker_role: 'tool' }],
    ['a document', { speaker_id: 'doc', speaker_role: 'external' }],
    ['a quote', { metadata: { quoted: true } }],
  ] as const)('asks when %s says that it changed', async (_name, speaker) => {
    const f = await inParis()
    await f.change(lyon, [paris], speaker)
    await asks(f)
  })

  it('asks when the change is still to come or has an end', async () => {
    const later = await inParis()
    await later.change(lyon, [paris], {}, { effective: '2026-04-01T00:00:00.000Z' })
    await later.flush()
    expect(await later.byStatement(paris)).toMatchObject({ epistemic_status: 'supported', valid_to: null })
    const visit = await inParis()
    await visit.change(lyon, [paris], {}, { until: '2026-04-01T00:00:00.000Z' })
    await visit.flush()
    expect(await visit.byStatement(paris)).toMatchObject({ epistemic_status: 'supported', valid_to: null })
  })

  it.each([
    ['by the person', { event_time: friday }],
    ['by the person without a time, received later', { event_time: null }],
    ['by a document received later', { speaker_id: 'doc', speaker_role: 'external' }],
  ] as const)('asks when the earlier value was stated after the message %s', async (_name, stated) => {
    const f = await inParis({ ...stated, session_id: 'later' })
    await f.change(lyon, [paris])
    await asks(f)
  })

  it('asks when another named person stated the earlier value, and not when the same person did', async () => {
    const other = await inParis(alice)
    await other.change(lyon, [paris], bob)
    await asks(other)
    const same = await inParis(alice)
    await same.change(lyon, [paris], alice)
    await same.flush()
    expect(await same.current()).toEqual([lyon])
  })

  it.each([
    ['the same words', paris], ['other words', 'Kai still lives in Paris.'],
  ] as const)('asks when the person takes the change back in the same window in %s', async (_name, again) => {
    const f = await inParis()
    await f.change(lyon, [paris])
    f.answers[again] = { op: 'NOOP', targets: [paris] }
    await f.say(again, { event_time: friday })
    await f.flush()
    expect(await f.questions()).toEqual([[lyon, again]])
  })

  it('asks when the Writer lists the withdrawal before the change', async () => {
    const f = await inParis()
    f.answers[paris] = { op: 'NOOP', targets: [paris] }
    await f.change(lyon, [paris])
    await f.say(paris, { event_time: friday })
    f.order.reversed = true
    await asks(f)
  })

  it('ignores a change the Writer attributes to a message it does not cite', async () => {
    const f = await inParis()
    f.answers[lyon] = { op: 'UPDATE', targets: [paris] }
    await f.say(lyon, { event_time: wednesday, speaker_id: 'agent', speaker_role: 'assistant' })
    await f.say('Thanks.', { event_time: wednesday })
    f.changes.set(lyon, 'Thanks.')
    await f.flush()
    expect(await f.questions()).toEqual([[paris, lyon]])
    expect(await f.current()).toEqual([paris, 'Thanks.'].toSorted())
  })
})

describe('an earlier value after a stated change', () => {
  it('is not asked about when an agent repeats it, and is when the person says it again', async () => {
    const f = await inParis()
    await f.change(lyon, [paris])
    await f.flush()
    f.answers[paris] = { op: 'UPDATE', targets: [lyon] }
    await f.say(paris, { speaker_id: 'agent', speaker_role: 'assistant', event_time: friday })
    await f.flush()
    expect(await f.questions()).toEqual([])
    expect(await f.current()).toEqual([lyon])
    await f.say(paris, { event_time: friday })
    await f.flush()
    expect(await f.questions()).toEqual([[lyon, paris]])
    expect(await f.current()).toEqual([lyon])
  })
})
