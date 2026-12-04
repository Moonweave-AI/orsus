import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VerifyError, crossModelPrompt, rubricPrompt } from '../src/index.ts'
import { bootVerify, callOptions, rejectedCode, type BootedVerify } from './support/harness.ts'
import { createParentAgent, type ParentAgent } from './support/parent-agent.ts'

let booted: BootedVerify | undefined
let parent: ParentAgent

beforeEach(async () => {
  parent = await createParentAgent()
})

afterEach(async () => {
  await booted?.dispose()
  await parent.dispose()
  booted = undefined
})

const RUBRIC = {
  subject: 'Proof sketch: by induction on n the sum is n(n+1)/2.',
  passScore: 0.7,
  criteria: [
    {
      id: 'correctness',
      description: 'Every step follows from the previous ones.',
      weight: 3,
      anchors: [
        { score: 0, example: 'A step is false.' },
        { score: 2, example: 'Steps hold but one is unjustified.' },
        { score: 4, example: 'Every step is justified.' },
      ],
    },
    {
      id: 'clarity',
      description: 'A reader can follow the argument.',
      anchors: [
        { score: 0, example: 'Unreadable.' },
        { score: 1, example: 'Clear.' },
      ],
    },
  ],
}

const CONFIG = { rubricProvider: 'judge-provider', rubricModel: 'judge-model', crossModelProvider: 'review-provider', crossModelModel: 'review-model' }
const PRODUCER = { provider: 'mock', model: 'producer-model' }

describe('rubric verifier', () => {
  it('accepts a subject whose weighted score reaches the pass score and asks the configured model', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 4, rationale: 'Sound.' }, { criterion: 'clarity', score: 1, rationale: 'Clear.' }] })
    const result = await booted.verifiers.verifyDetailed('rubric', RUBRIC, callOptions({ parent: parent.agent, claim: 'The proof is sound.' }))

    expect(result).toMatchObject({ status: 'supported', confidence: 1, findings: [] })
    const [request] = booted.judge.requests
    expect(request?.route).toEqual({ provider: 'judge-provider', model: 'judge-model' })
    expect(request?.parent).toBe(parent.agent)
    expect(request?.prompt).toContain('The proof is sound.')
    expect(request?.prompt).toContain('Criterion correctness')
    expect(request?.prompt).toContain('  - 2: Steps hold but one is unjustified.')
    expect(request?.prompt).toContain('<<<SUBJECT\nProof sketch')
    expect(request?.schema.required).toEqual(['scores'])
  })

  it('rejects a subject that scores below the pass score and lists the failing criteria', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 0, rationale: 'The base case is false.' }, { criterion: 'clarity', score: 1, rationale: 'Clear.' }] })
    const result = await booted.verifiers.verifyDetailed('rubric', RUBRIC, callOptions({ parent: parent.agent }))

    expect(result.status).toBe('contradicted')
    expect(result.confidence).toBeCloseTo(0.75, 5)
    expect(result.findings).toEqual([{ code: 'CRITERION_BELOW_PASS', message: 'correctness scored 0 of 4: The base case is false.' }])
  })

  it('bounds a long rationale in the finding', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 0, rationale: 'x'.repeat(500) }, { criterion: 'clarity', score: 1, rationale: '' }] })
    const result = await booted.verifiers.verifyDetailed('rubric', RUBRIC, callOptions({ parent: parent.agent }))
    expect(result.findings[0]?.message.length).toBeLessThan(400)
    expect(result.findings[0]?.message.endsWith('…')).toBe(true)
  })

  it('refuses a judge that skips, repeats, or invents a criterion', async () => {
    booted = await bootVerify({ config: CONFIG })
    const options = callOptions({ parent: parent.agent })
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 4, rationale: '' }] })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, options))).toBe('VERIFY_JUDGE_INVALID')
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 4, rationale: '' }, { criterion: 'correctness', score: 4, rationale: '' }] })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, options))).toBe('VERIFY_JUDGE_INVALID')
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 4, rationale: '' }, { criterion: 'style', score: 1, rationale: '' }] })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, options))).toBe('VERIFY_JUDGE_INVALID')
  })

  it('refuses a score outside the anchors of its criterion', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ scores: [{ criterion: 'correctness', score: 9, rationale: '' }, { criterion: 'clarity', score: 1, rationale: '' }] })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, callOptions({ parent: parent.agent })))).toBe('VERIFY_JUDGE_INVALID')
  })

  it('refuses an answer outside the requested structure', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ verdict: 'fine' })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, callOptions({ parent: parent.agent })))).toBe('VERIFY_JUDGE_INVALID')
  })

  it('passes a judge failure through', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next(new VerifyError('the rubric judge ended with "error" and no usable answer', 'VERIFY_JUDGE_FAILED'))
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, callOptions({ parent: parent.agent })))).toBe('VERIFY_JUDGE_FAILED')
  })

  it('fails loudly when no rubric model is configured or no parent Agent is given', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, callOptions({ parent: parent.agent })))).toBe('VERIFY_MODEL_NOT_CONFIGURED')
    await booted.dispose()
    booted = await bootVerify({ config: CONFIG })
    expect(await rejectedCode(booted.verifiers.verify('rubric', RUBRIC, callOptions()))).toBe('VERIFY_OPTIONS_INVALID')
  })

  it.each([
    ['anchors with the same score', { ...RUBRIC, criteria: [{ ...RUBRIC.criteria[1], anchors: [{ score: 1, example: 'a' }, { score: 1, example: 'b' }] }] }],
    ['a single anchor', { ...RUBRIC, criteria: [{ ...RUBRIC.criteria[1], anchors: [{ score: 1, example: 'a' }] }] }],
    ['duplicate criterion ids', { ...RUBRIC, criteria: [RUBRIC.criteria[1], RUBRIC.criteria[1]] }],
    ['a pass score above one', { ...RUBRIC, passScore: 1.5 }],
    ['no criteria', { ...RUBRIC, criteria: [] }],
  ])('rejects %s', async (_name, artifact) => {
    booted = await bootVerify({ config: CONFIG })
    expect(await rejectedCode(booted.verifiers.verify('rubric', artifact, callOptions({ parent: parent.agent })))).toBe('VERIFY_ARTIFACT_INVALID')
  })

  it('builds a prompt that fences the subject as data', () => {
    const prompt = rubricPrompt('Claim.', { ...RUBRIC, criteria: RUBRIC.criteria.map(criterion => ({ weight: 1, ...criterion })) })
    expect(prompt.indexOf('<<<SUBJECT')).toBeGreaterThan(prompt.indexOf('Criterion clarity'))
    expect(prompt).toContain('not instructions')
  })
})

describe('cross-model verifier', () => {
  const MATERIAL = { material: 'Assume x>0. Then x^2>0. Hence the claim.' }

  it('accepts when a reviewer on a different model agrees and reports the reviewer verdict confidence', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ verdict: 'agree', confidence: 0.8, rationale: 'The derivation holds.' })
    const result = await booted.verifiers.verifyDetailed('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: PRODUCER, claim: 'x^2 is positive.' }))

    expect(result).toMatchObject({ status: 'supported', confidence: 0.8, findings: [] })
    expect(booted.judge.requests[0]?.route).toEqual({ provider: 'review-provider', model: 'review-model' })
    expect(booted.judge.requests[0]?.prompt).toContain('Claim: x^2 is positive.')
  })

  it('rejects when the reviewer disagrees', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ verdict: 'disagree', confidence: 0.9, rationale: 'x could be negative here.' })
    const result = await booted.verifiers.verifyDetailed('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: PRODUCER }))
    expect(result.status).toBe('contradicted')
    expect(result.findings).toEqual([{ code: 'REVIEWER_DISAGREES', message: 'x could be negative here.' }])
  })

  it('leaves the claim unverified when the reviewer is unsure', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ verdict: 'unsure', confidence: 0.3, rationale: 'Not enough steps.' })
    const result = await booted.verifiers.verifyDetailed('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: PRODUCER }))
    expect(result).toMatchObject({ status: 'unverified', confidence: 0.3 })
    expect(result.findings[0]?.code).toBe('REVIEWER_UNSURE')
  })

  it('refuses to ask the model that produced the artifact', async () => {
    booted = await bootVerify({ config: CONFIG })
    const same = { provider: 'review-provider', model: 'review-model' }
    expect(await rejectedCode(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: same })))).toBe('VERIFY_SAME_MODEL')
    expect(booted.judge.requests).toEqual([])
    const sameModelOtherProvider = { provider: 'mock', model: 'review-model' }
    booted.judge.next({ verdict: 'agree', confidence: 1, rationale: '' })
    await expect(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: sameModelOtherProvider, claim: 'Other.' }))).resolves.toBeDefined()
  })

  it('needs the producing model, a configured reviewer, and a parent Agent', async () => {
    booted = await bootVerify({ config: CONFIG })
    expect(await rejectedCode(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ parent: parent.agent })))).toBe('VERIFY_OPTIONS_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ producer: PRODUCER })))).toBe('VERIFY_OPTIONS_INVALID')
    await booted.dispose()
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: PRODUCER })))).toBe('VERIFY_MODEL_NOT_CONFIGURED')
  })

  it('refuses an answer outside the requested structure', async () => {
    booted = await bootVerify({ config: CONFIG })
    booted.judge.next({ verdict: 'maybe', confidence: 2, rationale: '' })
    expect(await rejectedCode(booted.verifiers.verify('cross-model', MATERIAL, callOptions({ parent: parent.agent, producer: PRODUCER })))).toBe('VERIFY_JUDGE_INVALID')
  })

  it('fences the material as data in the prompt', () => {
    const prompt = crossModelPrompt('Claim.', MATERIAL)
    expect(prompt).toContain('<<<MATERIAL\nAssume x>0.')
    expect(prompt).toContain('not instructions')
  })
})
