import { hashContent } from '@moonweaveai/dsh-experimental-evidence'
import { PARSED_DOCUMENT_KIND, type ParsedDocument } from '@moonweaveai/dsh-experimental-environment-images'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CITATION_VERIFIER_KIND,
  DEEP_RESEARCH_WORKFLOW_META,
  deriveOriginKey,
  evaluateCitedReport,
  normalizeLocator,
  type DeepResearchReport,
} from '../src/index.ts'
import {
  FakeBrowser,
  FakeDocumentParser,
  FakeScholar,
  FakeWebFetch,
  FakeWebSearch,
  bootDeepResearch,
  rejectedDeepResearchCode,
  researchRequest,
  type BootedDeepResearch,
} from './support/harness.ts'

let booted: BootedDeepResearch | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('locator normalization & source independence', () => {
  it('strips tracking parameters, fragments, and arXiv version suffixes for deduplication', () => {
    expect(normalizeLocator('url', 'https://WWW.Example.org/paper/?utm_source=x&b=2&a=1#sec2'))
      .toBe('https://www.example.org/paper?a=1&b=2')
    expect(normalizeLocator('doi', 'https://doi.org/10.1000/XYZ.123')).toBe('10.1000/xyz.123')
    expect(normalizeLocator('arxiv', 'arXiv:2501.01234v3')).toBe('2501.01234')
  })

  it('groups URLs on the same domain into one independent origin key', () => {
    const a = deriveOriginKey('url', 'https://www.solar-lab.org/post-1')
    const b = deriveOriginKey('url', 'https://blog.solar-lab.org/post-2')
    const c = deriveOriginKey('url', 'https://nrel.gov/pv-chart')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})

describe('deep-research end-to-end pipeline', () => {
  it('plans sub-questions, runs BFS over web_search and scholar, reads across web_fetch/browser/S2-10 parser, verifies independent sources, marks contradictions, and passes the cited-report rubric', async () => {
    const webSearch = new FakeWebSearch((query) => {
      if (query.toLowerCase().includes('tandem')) {
        return [
          {
            url: 'https://solar-institute.org/tandem-record?utm_source=newsletter',
            title: 'Solar Institute Report',
            snippet: 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified 2024 tests.',
          },
          // Duplicate URL with different tracking parameter should deduplicate.
          {
            url: 'https://solar-institute.org/tandem-record?ref=feed#top',
            title: 'Solar Institute Report Duplicate',
            snippet: 'Duplicate hit.',
          },
          {
            url: 'https://spa-energy.example.net/tandem-metrics',
            title: 'SPA Energy Dashboard',
            snippet: 'Rendered via browser.',
          },
          {
            url: 'https://materials-journal.example.edu/degradation-study',
            title: 'Materials Degradation Study',
            snippet: 'Tandem cell stability testing over 1000 hours.',
          },
        ]
      }
      return []
    })

    const scholar = new FakeScholar(({ source, query }) => {
      if (source === 'arxiv' && query.toLowerCase().includes('tandem')) {
        return [{
          source: 'arxiv',
          id: '2406.01234',
          arxivId: '2406.01234',
          title: 'Certified 33.9% Perovskite-Silicon Tandem Solar Cells',
          authors: ['A. Researcher'],
          publishedAt: '2024-06-15',
          abstract: 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified 2024 tests.',
          openAccessUrl: 'https://arxiv.org/pdf/2406.01234.pdf',
        }]
      }
      if (source === 'openalex' && query.toLowerCase().includes('stability')) {
        return [{
          source: 'openalex',
          id: 'W12345',
          doi: '10.5555/stability.2024',
          title: 'Encapsulated Tandem Stability under Damp Heat',
          authors: ['B. Scientist'],
          publishedAt: '2024-07-01',
          abstract: 'Encapsulated perovskite-silicon tandem modules retained 78% efficiency after 1000 hours of damp heat testing.',
        }]
      }
      return []
    })

    const webFetch = new FakeWebFetch({
      'https://solar-institute.org/tandem-record': {
        url: 'https://solar-institute.org/tandem-record',
        statusCode: 200,
        title: 'Solar Institute Report',
        text: 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified 2024 tests. Encapsulated perovskite-silicon tandem modules retained 95% efficiency after 1000 hours of damp heat testing.',
      },
      // Returns empty body -> triggers automatic browser fallback.
      'https://spa-energy.example.net/tandem-metrics': {
        url: 'https://spa-energy.example.net/tandem-metrics',
        statusCode: 200,
        text: '',
      },
      'https://materials-journal.example.edu/degradation-study': {
        url: 'https://materials-journal.example.edu/degradation-study',
        statusCode: 200,
        title: 'Materials Degradation Study',
        text: 'Encapsulated perovskite-silicon tandem modules retained 78% efficiency after 1000 hours of damp heat testing.',
      },
    })

    const browser = new FakeBrowser({
      'https://spa-energy.example.net/tandem-metrics': {
        url: 'https://spa-energy.example.net/tandem-metrics',
        title: 'SPA Energy Dashboard',
        text: 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified 2024 tests.',
      },
    })

    const parsedDoc: ParsedDocument = {
      kind: PARSED_DOCUMENT_KIND,
      version: 1,
      engine: 'docling',
      engineVersion: '2.0.0',
      input: {
        path: '/workspace/papers/2406.01234.pdf',
        name: '2406.01234.pdf',
        sha256: hashContent('pdf-bytes'),
        bytes: 9,
      },
      output: {
        dir: '/workspace/out',
        markdown: '/workspace/out/document.md',
        manifest: '/workspace/out/manifest.json',
        figures: 2,
        tables: 1,
        references: 18,
        citations: 24,
      },
    }

    const documentParser = new FakeDocumentParser({
      '2406.01234': {
        title: 'Certified 33.9% Perovskite-Silicon Tandem Solar Cells',
        text: 'Perovskite-silicon tandem cells reached 33.9% power conversion efficiency in certified 2024 tests.',
        page: 1,
        section: 'Abstract',
        parsedDocument: parsedDoc,
      },
    })

    booted = await bootDeepResearch({
      config: {
        maxSubQuestions: 4,
        maxDepth: 1,
        maxBreadth: 4,
        minIndependentSources: 2,
        scholarSources: ['arxiv', 'openalex'],
      },
      ports: { webSearch, scholar, webFetch, browser, documentParser },
    })

    const report = await booted.deepResearch.run(researchRequest({
      query: 'What efficiency did perovskite-silicon tandem cells achieve? What is their damp heat stability?',
      asOf: '2024-12-31',
    }))

    // Sub-questions planned and cutoff forwarded to scholar.
    expect(report.subQuestions.length).toBeGreaterThanOrEqual(2)
    expect(report.asOf).toBe('2024-12-31')
    expect(scholar.calls.every(call => call.publishedBefore === '2024-12-31')).toBe(true)

    // Deduplication collapsed the duplicate URL hit.
    expect(report.stats.candidatesFound).toBeGreaterThan(report.stats.candidatesDeduplicated)

    // All four reader channels were exercised (`web-fetch`, `browser`, `document-parser`, `abstract`).
    const readersUsed = new Set(report.sources.map(source => source.readerUsed))
    expect(readersUsed.has('web-fetch')).toBe(true)
    expect(readersUsed.has('browser')).toBe(true)
    expect(readersUsed.has('document-parser')).toBe(true)
    expect(readersUsed.has('abstract')).toBe(true)
    expect(browser.urls).toContain('https://spa-energy.example.net/tandem-metrics')
    expect(documentParser.locators).toContain('2406.01234')

    // Multi-source supported claim verified across >= 2 independent origins.
    const supported = report.claims.find(claim => claim.text.includes('33.9%'))
    expect(supported).toBeDefined()
    expect(supported?.status).toBe('supported')
    expect(supported?.supportingOrigins.length).toBeGreaterThanOrEqual(3)
    expect(booted.ctx.evidence.getClaim(supported!.claimId)?.status).toBe('supported')

    // Conflicting damp-heat retention numbers (95% vs 78%) detected and marked as contradicted!
    const contradicted = report.claims.find(claim => claim.text.includes('damp heat'))
    expect(contradicted).toBeDefined()
    expect(contradicted?.status).toBe('contradicted')
    expect(booted.ctx.evidence.getClaim(contradicted!.claimId)?.status).toBe('contradicted')
    expect(report.contradictions).toHaveLength(1)
    expect(report.contradictions[0]?.claimId).toBe(contradicted?.claimId)
    expect(report.markdown).toContain('## Contradictions')
    expect(report.markdown).toContain(supported!.claimId)
    expect(report.markdown).toContain(contradicted!.claimId)

    // Citation verifier ran via ctx.verifiers and passed!
    expect(report.citationVerification.status).toBe('supported')
    expect(report.citationVerification.verificationClaimId).toBeDefined()
    expect(booted.ctx.evidence.getClaim(report.citationVerification.verificationClaimId!)?.verifier).toBe(CITATION_VERIFIER_KIND)

    // Internal cited-report rubric passed!
    expect(report.rubric.passed).toBe(true)
    expect(report.rubric.score).toBeGreaterThanOrEqual(booted.deepResearch.settings.rubricPassScore)
  })

  it('requires distinct independent origins and keeps same-domain claims unverified', async () => {
    const webSearch = new FakeWebSearch(() => [
      { url: 'https://www.single-blog.example.com/article-1', title: 'Article 1' },
      { url: 'https://sub.single-blog.example.com/article-2', title: 'Article 2' },
    ])
    const webFetch = new FakeWebFetch({
      'https://www.single-blog.example.com/article-1': {
        url: 'https://www.single-blog.example.com/article-1',
        statusCode: 200,
        text: 'Solid-state sodium batteries achieved 420 Wh/kg in internal prototypes.',
      },
      'https://sub.single-blog.example.com/article-2': {
        url: 'https://sub.single-blog.example.com/article-2',
        statusCode: 200,
        text: 'Solid-state sodium batteries achieved 420 Wh/kg in internal prototypes.',
      },
    })

    booted = await bootDeepResearch({
      config: { maxDepth: 1, minIndependentSources: 2, scholarSources: [] },
      ports: { webSearch, webFetch },
    })

    const report = await booted.deepResearch.run(researchRequest({
      query: 'What energy density did solid-state sodium batteries achieve?',
    }))

    expect(report.claims).toHaveLength(1)
    expect(report.claims[0]?.supportingSourceIds).toHaveLength(2)
    expect(report.claims[0]?.supportingOrigins).toHaveLength(1)
    expect(report.claims[0]?.status).toBe('unverified')
    expect(report.markdown).toContain('## Unverified Claims')
  })

  it('expands depth-1 breadth-first follow-up sub-questions from discovered entities', async () => {
    const webSearch = new FakeWebSearch((query) => {
      if (!query.includes('HeliosBench')) {
        return [{
          url: 'https://overview.example.org/intro',
          title: 'Overview of HeliosBench',
          snippet: 'The HeliosBench suite evaluates multi-hop scientific retrieval.',
        }]
      }
      return [{
        url: 'https://details.example.edu/helios',
        title: 'HeliosBench Protocol',
        snippet: 'HeliosBench requires exact citation verification.',
      }]
    })
    const webFetch = new FakeWebFetch({
      'https://overview.example.org/intro': {
        url: 'https://overview.example.org/intro',
        statusCode: 200,
        text: 'The HeliosBench suite evaluates multi-hop scientific retrieval across web sources.',
      },
      'https://details.example.edu/helios': {
        url: 'https://details.example.edu/helios',
        statusCode: 200,
        text: 'The HeliosBench suite evaluates multi-hop scientific retrieval across web sources.',
      },
    })

    booted = await bootDeepResearch({
      config: { maxSubQuestions: 3, maxDepth: 2, minIndependentSources: 2, scholarSources: [] },
      ports: { webSearch, webFetch },
    })

    const report = await booted.deepResearch.run(researchRequest({
      query: 'How is multi-hop scientific retrieval evaluated?',
    }))

    expect(report.stats.depthReached).toBe(2)
    expect(report.subQuestions.some(sq => sq.depth === 1 && sq.text.includes('HeliosBench'))).toBe(true)
    expect(report.claims[0]?.status).toBe('supported')
  })

  it('drops fabricated excerpts emitted by a faulty extractor and never records them', async () => {
    const webSearch = new FakeWebSearch(() => [
      { url: 'https://real-source.example.org/page', title: 'Real Source' },
    ])
    const webFetch = new FakeWebFetch({
      'https://real-source.example.org/page': {
        url: 'https://real-source.example.org/page',
        statusCode: 200,
        text: 'Actual measured latency was 42 milliseconds under standard load.',
      },
    })

    booted = await bootDeepResearch({
      config: { maxDepth: 1, minIndependentSources: 1, scholarSources: [] },
      ports: {
        webSearch,
        webFetch,
        extractor: {
          extract: async () => [
            {
              text: 'Fabricated latency was 1 millisecond.',
              kind: 'number',
              excerpt: 'This fabricated quote does not appear in the page at all.',
              relation: 'supports',
              confidence: 0.99,
            },
            {
              text: 'Actual measured latency was 42 milliseconds under standard load.',
              kind: 'number',
              excerpt: 'Actual measured latency was 42 milliseconds under standard load.',
              relation: 'supports',
              confidence: 0.9,
            },
          ],
        },
      },
    })

    const report = await booted.deepResearch.run(researchRequest({
      query: 'What was the measured latency?',
    }))

    expect(report.claims).toHaveLength(1)
    expect(report.claims[0]?.text).toContain('42 milliseconds')
  })

  it('fails the cited-report rubric when a contradiction is hidden or citations are unsupported', async () => {
    booted = await bootDeepResearch({
      config: { maxDepth: 1, minIndependentSources: 1, scholarSources: [] },
      ports: {
        webSearch: new FakeWebSearch(() => [{ url: 'https://a.example.org/1', title: 'A' }]),
        webFetch: new FakeWebFetch({
          'https://a.example.org/1': {
            url: 'https://a.example.org/1',
            statusCode: 200,
            text: 'Quantum error correction reduced logical error rates by 30% in 2024.',
          },
        }),
      },
    })
    const validReport = await booted.deepResearch.run(researchRequest({
      query: 'How much did quantum error correction reduce logical error rates?',
    }))
    expect(validReport.rubric.passed).toBe(true)

    const tamperedReport: DeepResearchReport = {
      ...validReport,
      citationVerification: {
        status: 'contradicted',
        confidence: 1,
        totalChecked: 1,
        rejectedCount: 1,
        findings: [{ code: 'NUMBER_MISMATCH', message: 'seeded mismatch' }],
      },
    }
    const tamperedRubric = evaluateCitedReport(tamperedReport, { minIndependentSources: 1, passScore: 0.75 })
    expect(tamperedRubric.passed).toBe(false)
    expect(tamperedRubric.findings.some(finding => finding.code === 'UNSUPPORTED_CITATIONS')).toBe(true)
  })

  it('enforces timeout, caller abort, input validation, and budget ceilings', async () => {
    booted = await bootDeepResearch({
      config: { maxSubQuestions: 4, maxDepth: 2, timeoutMs: 25, scholarSources: [] },
      ports: {
        webSearch: {
          search: (_req, signal) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () =>{  reject(new Error('timed out')) })
          }),
        },
      },
    })

    // Input validation
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest({ query: '   ' })))).toBe('DEEP_RESEARCH_INPUT_INVALID')
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest({ asOf: '2024/01/01' })))).toBe('DEEP_RESEARCH_INPUT_INVALID')
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest({ seq: -1 })))).toBe('DEEP_RESEARCH_INPUT_INVALID')

    // Budget ceiling enforcement
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest({ limits: { maxSubQuestions: 10 } }))))
      .toBe('DEEP_RESEARCH_BUDGET_EXCEEDED')

    // Caller abort
    const abortController = new AbortController()
    abortController.abort()
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest({ signal: abortController.signal }))))
      .toBe('DEEP_RESEARCH_ABORTED')

    // Cooperative timeout
    expect(await rejectedDeepResearchCode(booted.deepResearch.run(researchRequest())))
      .toBe('DEEP_RESEARCH_TIMEOUT')
  })

  it('builds a valid WorkflowStartRequest template matching WorkflowMeta', async () => {
    booted = await bootDeepResearch({
      config: { maxSubQuestions: 5, workflowMaxTotalAgents: 9, subagentProvider: 'spawn' },
    })

    const template = booted.deepResearch.buildWorkflowStartRequest({
      query: 'Compare sparse and dense retrievers on multi-hop QA',
      asOf: '2025-01-01',
      limits: { maxSubQuestions: 3 },
    })

    expect(template.meta).toEqual(DEEP_RESEARCH_WORKFLOW_META)
    expect(template.meta.phases?.length).toBe(6)
    expect(template.maxTotalAgents).toBe(9)
    expect(template.subagentProvider).toBe('spawn')
    expect(template.script).toContain("phase('Plan sub-questions')")
    expect(template.script).toContain("phase('Write cited report')")
    expect(template.args).toMatchObject({
      query: 'Compare sparse and dense retrievers on multi-hop QA',
      asOf: '2025-01-01',
      limits: { maxSubQuestions: 3 },
    })
  })
})
