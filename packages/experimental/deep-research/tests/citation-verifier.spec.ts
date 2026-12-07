import {
  ClaimId,
  EvidenceActorId,
  SourceId,
  hashContent,
  type EvidenceActor,
} from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CITATION_VERIFIER_KIND,
  checkExcerptSupportsSentence,
  type CitationArtifact,
} from '../src/index.ts'
import { bootDeepResearch, type BootedDeepResearch } from './support/harness.ts'

const ACTOR: EvidenceActor = { kind: 'session', id: EvidenceActorId('verifier-session') }
const SESSION = SessionId('session-citation-1')

let booted: BootedDeepResearch | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

async function seedClaim(
  b: BootedDeepResearch,
  opts: {
    readonly locator: string
    readonly text: string
    readonly excerpt?: string
    readonly claimText: string
  },
): Promise<{ readonly claimId: ClaimId; readonly sourceId: SourceId }> {
  const source = await b.ctx.evidence.addSource({
    kind: 'url',
    locator: opts.locator,
    contentHash: hashContent(opts.text),
    ...opts.excerpt === undefined ? {} : { excerpt: opts.excerpt },
  })
  const claim = await b.ctx.evidence.addClaim({
    text: opts.claimText,
    kind: 'fact',
    confidence: 0.9,
    createdBy: ACTOR,
    session: SESSION,
    seq: 1,
    status: 'supported',
    sources: [{ sourceId: source.id, relation: 'supports' }],
  })
  return { claimId: claim.id, sourceId: source.id }
}

describe('citation verifier (ctx.verifiers kind="citation")', () => {
  it('accepts a valid citation whose excerpt directly supports the citing sentence', async () => {
    booted = await bootDeepResearch()
    const excerpt = 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified laboratory tests in 2024.'
    const seeded = await seedClaim(booted, {
      locator: 'https://solar-lab.example.org/tandem-2024',
      text: `Background paragraph. ${excerpt} Closing note.`,
      excerpt,
      claimText: excerpt,
    })

    const artifact: CitationArtifact = {
      citations: [{
        sentence: `Certified laboratory tests in 2024 recorded 33.9% efficiency for perovskite-silicon tandem cells [${seeded.claimId}].`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
        sourceText: `Background paragraph. ${excerpt} Closing note.`,
      }],
    }

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, artifact, {
      claim: 'Citation matches its excerpt.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 2,
      cwd: '/workspace',
    })

    expect(result.status).toBe('supported')
    expect(result.findings).toEqual([])
    expect(booted.ctx.evidence.getClaim(result.claimId)?.verifier).toBe(CITATION_VERIFIER_KIND)
  })

  it('rejects a seeded unsupported citation where the excerpt discusses an unrelated topic', async () => {
    booted = await bootDeepResearch()
    const excerpt = 'Atlantic salmon populations migrated upstream during the autumn rainfall peak.'
    const seeded = await seedClaim(booted, {
      locator: 'https://ecology.example.org/salmon',
      text: excerpt,
      excerpt,
      claimText: 'Tandem solar cells reached 33.9% efficiency.',
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `Perovskite-silicon tandem solar cells achieved 33.9% efficiency in 2024 [${seeded.claimId}].`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Seeded unrelated citation check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 3,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings.length).toBeGreaterThan(0)
    expect(['NUMBER_MISMATCH', 'EXCERPT_DOES_NOT_SUPPORT_SENTENCE']).toContain(result.findings[0]?.code)
  })

  it('rejects a seeded unsupported citation with a mismatched numeric figure', async () => {
    booted = await bootDeepResearch()
    const excerpt = 'The clinical cohort enrolled 120 patients and observed a 18% reduction in recurrence.'
    const seeded = await seedClaim(booted, {
      locator: 'https://med.example.org/cohort',
      text: excerpt,
      excerpt,
      claimText: excerpt,
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `The clinical cohort enrolled 120 patients and observed a 45% reduction in recurrence [${seeded.claimId}].`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Numeric distortion check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 4,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings[0]?.code).toBe('NUMBER_MISMATCH')
    expect(result.findings[0]?.message).toContain('45%')
  })

  it('rejects a seeded unsupported citation whose excerpt negates or reverses the sentence', async () => {
    booted = await bootDeepResearch()
    const excerpt = 'Randomized trials found no evidence that vitamin D supplementation decreases fracture risk in healthy adults.'
    const seeded = await seedClaim(booted, {
      locator: 'https://trials.example.org/vitd',
      text: excerpt,
      excerpt,
      claimText: excerpt,
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `Randomized trials found that vitamin D supplementation decreases fracture risk in healthy adults [${seeded.claimId}].`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Polarity flip check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 5,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings[0]?.code).toBe('EXCERPT_CONTRADICTS_SENTENCE')
  })

  it('rejects directional antonym inversions such as increased vs decreased', () => {
    const check = checkExcerptSupportsSentence(
      'Model quantization increased peak memory usage across inference workloads.',
      'Model quantization decreased peak memory usage across inference workloads.',
      { supportThreshold: 0.45, minKeywordLength: 3 },
    )
    expect(check.supported).toBe(false)
    expect(check.code).toBe('EXCERPT_CONTRADICTS_SENTENCE')
  })

  it('rejects negated substring citations ("Trials found no evidence that X reduces Y." cited as "X reduces Y.")', async () => {
    const direct = checkExcerptSupportsSentence(
      'X reduces Y.',
      'Trials found no evidence that X reduces Y.',
      { supportThreshold: 0.45, minKeywordLength: 3 },
    )
    expect(direct.supported).toBe(false)
    expect(direct.code).toBe('EXCERPT_CONTRADICTS_SENTENCE')

    const vitaminDirect = checkExcerptSupportsSentence(
      'Vitamin D reduces fractures.',
      'Trials found no evidence that vitamin D reduces fractures.',
      { supportThreshold: 0.45, minKeywordLength: 3 },
    )
    expect(vitaminDirect.supported).toBe(false)
    expect(vitaminDirect.code).toBe('EXCERPT_CONTRADICTS_SENTENCE')

    // End-to-end through ctx.verifiers as well.
    booted = await bootDeepResearch()
    const excerpt = 'Trials found no evidence that X reduces Y.'
    const seeded = await seedClaim(booted, {
      locator: 'https://trials.example.org/x-reduces-y',
      text: excerpt,
      excerpt,
      claimText: excerpt,
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `X reduces Y. [${seeded.claimId}]`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Negated substring rejection check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 8,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings[0]?.code).toBe('EXCERPT_CONTRADICTS_SENTENCE')
  })

  it('rejects numerically truncated substring citations ("gain of 10" vs "gain of 100") while accepting exact bounded matches', async () => {
    const truncated = checkExcerptSupportsSentence(
      'gain of 10',
      'gain of 100',
      { supportThreshold: 0.45, minKeywordLength: 3 },
    )
    expect(truncated.supported).toBe(false)
    expect(truncated.code).toBe('NUMBER_MISMATCH')

    const exact = checkExcerptSupportsSentence(
      'gain of 100',
      'The intervention achieved a gain of 100 across cohorts.',
      { supportThreshold: 0.45, minKeywordLength: 3 },
    )
    expect(exact.supported).toBe(true)
    expect(exact.score).toBe(1)

    booted = await bootDeepResearch()
    const excerpt = 'The intervention achieved a gain of 100 across cohorts.'
    const seeded = await seedClaim(booted, {
      locator: 'https://bench.example.org/gain-100',
      text: excerpt,
      excerpt,
      claimText: excerpt,
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `gain of 10 [${seeded.claimId}]`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Truncated number rejection check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 9,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings[0]?.code).toBe('NUMBER_MISMATCH')
  })

  it('rejects caller-supplied fabricated excerpts on unretracted claims whether sourceId is supplied or omitted', async () => {
    booted = await bootDeepResearch()
    const storedExcerpt = 'Atlantic salmon populations migrated upstream during the autumn rainfall peak.'
    const seeded = await seedClaim(booted, {
      locator: 'https://ecology.example.org/salmon-2',
      text: storedExcerpt,
      excerpt: storedExcerpt,
      claimText: storedExcerpt,
    })

    const noExcerptSeed = await seedClaim(booted, {
      locator: 'https://ecology.example.org/empty-excerpt',
      text: 'Stored source without excerpt.',
      claimText: 'Stored source without excerpt.',
    })

    const unlinkedClaim = await booted.ctx.evidence.addClaim({
      text: 'Claim with zero linked sources.',
      kind: 'fact',
      confidence: 0.5,
      createdBy: ACTOR,
      session: SESSION,
      seq: 10,
      status: 'unverified',
    })

    const fabricatedSentence = 'Room-temperature superconductors achieved 100% lossless transmission in 2024.'

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [
        // 1. Fabricated excerpt with explicit sourceId whose stored excerpt is different.
        {
          sentence: fabricatedSentence,
          claimId: seeded.claimId,
          sourceId: seeded.sourceId,
          excerpt: fabricatedSentence,
        },
        // 2. Fabricated excerpt without sourceId on a claim with a linked source.
        {
          sentence: fabricatedSentence,
          claimId: seeded.claimId,
          excerpt: fabricatedSentence,
        },
        // 3. Fabricated excerpt without sourceId on a claim with zero linked sources.
        {
          sentence: fabricatedSentence,
          claimId: unlinkedClaim.id,
          excerpt: fabricatedSentence,
        },
        // 4. Fabricated excerpt with sourceId whose stored source has no excerpt.
        {
          sentence: fabricatedSentence,
          claimId: noExcerptSeed.claimId,
          sourceId: noExcerptSeed.sourceId,
          excerpt: fabricatedSentence,
        },
      ],
    }, {
      claim: 'Fabricated excerpt rejection check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 11,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings.map(finding => finding.code)).toEqual([
      'EXCERPT_MISMATCH',
      'EXCERPT_MISMATCH',
      'SOURCE_NOT_LINKED',
      'EXCERPT_MISSING',
    ])

    // Confirm a legitimate caller-supplied excerpt matching the stored linked source is still accepted (with and without sourceId).
    const valid = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [
        {
          sentence: `Atlantic salmon populations migrated upstream during autumn rainfall [${seeded.claimId}].`,
          claimId: seeded.claimId,
          sourceId: seeded.sourceId,
          excerpt: storedExcerpt,
        },
        {
          sentence: `Atlantic salmon populations migrated upstream during autumn rainfall [${seeded.claimId}].`,
          claimId: seeded.claimId,
          excerpt: storedExcerpt,
        },
      ],
    }, {
      claim: 'Legitimate stored excerpt acceptance check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 12,
      cwd: '/workspace',
    })

    expect(valid.status).toBe('supported')
    expect(valid.findings).toEqual([])
  })

  it('rejects fabricated claim ids, retracted claims, missing excerpts, and excerpts absent from sourceText', async () => {
    booted = await bootDeepResearch()
    const noExcerpt = await seedClaim(booted, {
      locator: 'https://example.org/no-excerpt',
      text: 'Full body text.',
      claimText: 'A claim without an excerpt.',
    })
    const retracted = await seedClaim(booted, {
      locator: 'https://example.org/retracted',
      text: 'Retracted study reported 99% yield.',
      excerpt: 'Retracted study reported 99% yield.',
      claimText: 'Retracted study reported 99% yield.',
    })
    await booted.ctx.evidence.setStatus(retracted.claimId, 'retracted', { actor: ACTOR, note: 'withdrawn' })

    const fabricated = await seedClaim(booted, {
      locator: 'https://example.org/real',
      text: 'Actual page text talks only about weather forecasts.',
      excerpt: 'Perovskite cells reached 33.9% efficiency.',
      claimText: 'Perovskite cells reached 33.9% efficiency.',
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [
        { sentence: 'Missing claim.', claimId: 'claim-0000000000000000' },
        { sentence: 'A claim without an excerpt.', claimId: noExcerpt.claimId, sourceId: noExcerpt.sourceId },
        { sentence: 'Retracted study reported 99% yield.', claimId: retracted.claimId, sourceId: retracted.sourceId },
        {
          sentence: 'Perovskite cells reached 33.9% efficiency.',
          claimId: fabricated.claimId,
          sourceId: fabricated.sourceId,
          sourceText: 'Actual page text talks only about weather forecasts.',
        },
      ],
    }, {
      claim: 'Batch invalid citations check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 6,
      cwd: '/workspace',
    })

    expect(result.status).toBe('contradicted')
    expect(result.findings.map(finding => finding.code)).toEqual([
      'CLAIM_NOT_FOUND',
      'EXCERPT_MISSING',
      'CLAIM_RETRACTED',
      'EXCERPT_NOT_IN_SOURCE',
    ])
  })

  it('invokes an injected semantic citation judge after deterministic checks pass', async () => {
    const judgedSentences: string[] = []
    booted = await bootDeepResearch({
      ports: {
        citationJudge: {
          judgeSupport: async ({ sentence }) => {
            judgedSentences.push(sentence)
            return { supported: false, confidence: 0.2, reason: 'paraphrase overstates causal scope' }
          },
        },
      },
    })
    const excerpt = 'Observational cohorts showed higher sleep duration correlated with lower cortisol.'
    const seeded = await seedClaim(booted, {
      locator: 'https://sleep.example.org/cohort',
      text: excerpt,
      excerpt,
      claimText: excerpt,
    })

    const result = await booted.ctx.verifiers.verifyDetailed(CITATION_VERIFIER_KIND, {
      citations: [{
        sentence: `Higher sleep duration correlated with lower cortisol in observational cohorts [${seeded.claimId}].`,
        claimId: seeded.claimId,
        sourceId: seeded.sourceId,
      }],
    }, {
      claim: 'Judge rejection check.',
      claimKind: 'citation',
      createdBy: ACTOR,
      session: SESSION,
      seq: 7,
      cwd: '/workspace',
    })

    expect(judgedSentences).toHaveLength(1)
    expect(result.status).toBe('contradicted')
    expect(result.findings[0]?.code).toBe('CITATION_JUDGE_REJECTED')
  })
})
