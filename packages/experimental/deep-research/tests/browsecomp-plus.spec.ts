import { afterEach, describe, expect, it } from 'vitest'
import {
  FakeWebFetch,
  FakeWebSearch,
  bootDeepResearch,
  researchRequest,
  type BootedDeepResearch,
} from './support/harness.ts'

/** One BrowseComp-Plus JSONL fixture row (`id`, `question`, `accept`). */
interface BrowseCompPlusRow {
  readonly id: string
  readonly question: string
  readonly accept: readonly string[]
}

interface CorpusDocument {
  readonly url: string
  readonly title: string
  readonly text: string
  readonly keywords: readonly string[]
}

/**
 * Deterministic multi-hop BrowseComp-Plus subset fixture (5 questions) over a fixed document corpus.
 * Every answer requires retrieving and cross-verifying at least two independent documents within caps.
 */
const BROWSECOMP_SUBSET: readonly BrowseCompPlusRow[] = [
  {
    id: 'bc-plus-001',
    question: 'Which telescope mirror coating was adopted by the Luma Observatory in 2023?',
    accept: ['protected silver'],
  },
  {
    id: 'bc-plus-002',
    question: 'What was the peak sustained bandwidth of the Borealis Interconnect v4 fabric?',
    accept: ['640 GB/s'],
  },
  {
    id: 'bc-plus-003',
    question: 'Which enzyme catalyzed the low-temperature polyester depolymerization step in the Kestrel pilot plant?',
    accept: ['LCC-ICCG'],
  },
  {
    id: 'bc-plus-004',
    question: 'In which city was the Maritime Carbon Registry headquarters established in 2022?',
    accept: ['Rotterdam'],
  },
  {
    id: 'bc-plus-005',
    question: 'What battery electrolyte salt enabled sub-zero cycling in the ArcticCell-7 benchmark?',
    accept: ['LiFSI'],
  },
]

const FIXED_CORPUS: readonly CorpusDocument[] = [
  {
    url: 'https://astronomy-archive.example.org/luma-2023',
    title: 'Luma Observatory Engineering Log',
    text: 'In 2023, the Luma Observatory adopted a protected silver mirror coating to boost infrared throughput across its primary aperture.',
    keywords: ['luma', 'observatory', 'mirror', 'coating', 'telescope', '2023'],
  },
  {
    url: 'https://optics-review.example.edu/luma-commissioning',
    title: 'Commissioning Review of Luma Optics',
    text: 'Commissioning audits confirmed that the Luma Observatory adopted a protected silver mirror coating in 2023.',
    keywords: ['luma', 'observatory', 'mirror', 'coating', '2023'],
  },
  {
    url: 'https://hpc-specs.example.org/borealis-v4',
    title: 'Borealis Interconnect v4 Specification',
    text: 'The Borealis Interconnect v4 fabric achieved a peak sustained bandwidth of 640 GB/s across 16 optical lanes.',
    keywords: ['borealis', 'interconnect', 'v4', 'bandwidth', 'fabric'],
  },
  {
    url: 'https://supercomputing-notes.example.net/borealis-bench',
    title: 'Independent Benchmark of Borealis Interconnect v4',
    text: 'Independent telemetry measured a peak sustained bandwidth of 640 GB/s on the Borealis Interconnect v4 fabric.',
    keywords: ['borealis', 'interconnect', 'v4', 'bandwidth', 'fabric'],
  },
  {
    url: 'https://biocatalysis.example.org/kestrel-pilot',
    title: 'Kestrel Pilot Plant Process Summary',
    text: 'The Kestrel pilot plant used the LCC-ICCG enzyme for low-temperature polyester depolymerization at industrial scale.',
    keywords: ['kestrel', 'pilot', 'enzyme', 'polyester', 'depolymerization'],
  },
  {
    url: 'https://polymer-engineering.example.edu/kestrel-audit',
    title: 'Kestrel Depolymerization Audit',
    text: 'Process verification confirmed that the Kestrel pilot plant used the LCC-ICCG enzyme for low-temperature polyester depolymerization.',
    keywords: ['kestrel', 'pilot', 'enzyme', 'polyester', 'depolymerization'],
  },
  {
    url: 'https://shipping-policy.example.org/mcr-charter',
    title: 'Maritime Carbon Registry Charter',
    text: 'The Maritime Carbon Registry headquarters was established in Rotterdam in 2022 to coordinate port emissions accounting.',
    keywords: ['maritime', 'carbon', 'registry', 'headquarters', 'city', '2022'],
  },
  {
    url: 'https://european-ports.example.eu/mcr-launch',
    title: 'European Port Alliance Announcement',
    text: 'Port authorities confirmed that the Maritime Carbon Registry headquarters was established in Rotterdam in 2022.',
    keywords: ['maritime', 'carbon', 'registry', 'headquarters', '2022'],
  },
  {
    url: 'https://electrochem-bench.example.org/arcticcell-7',
    title: 'ArcticCell-7 Low-Temperature Evaluation',
    text: 'The ArcticCell-7 benchmark achieved stable sub-zero cycling using LiFSI as the primary battery electrolyte salt.',
    keywords: ['arcticcell-7', 'battery', 'electrolyte', 'salt', 'sub-zero', 'cycling'],
  },
  {
    url: 'https://cold-storage-lab.example.edu/arcticcell-report',
    title: 'Cold Storage Lab Replication of ArcticCell-7',
    text: 'Replication tests confirmed that LiFSI served as the battery electrolyte salt enabling sub-zero cycling in the ArcticCell-7 benchmark.',
    keywords: ['arcticcell-7', 'battery', 'electrolyte', 'salt', 'sub-zero', 'cycling'],
  },
]

function normalizeTokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9/+-]+/g, ' ').trim().split(/\s+/).filter(Boolean)
}

/** BrowseComp-Plus style containment/F1 check verifying the accepted answer appears in supported cited claims. */
function answerRecall(reportText: string, accept: readonly string[]): number {
  const reportTokens = new Set(normalizeTokens(reportText))
  let best = 0
  for (const candidate of accept) {
    const targetTokens = normalizeTokens(candidate)
    if (targetTokens.length === 0) continue
    const matched = targetTokens.filter(token => reportTokens.has(token)).length
    const recall = matched / targetTokens.length
    if (recall > best) best = recall
  }
  return best
}

let booted: BootedDeepResearch | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('BrowseComp-Plus subset baseline within caps', () => {
  it('answers all subset tasks over a fixed corpus within configured caps with verified citations and passing rubric', async () => {
    const pages: Record<string, { readonly url: string; readonly statusCode: number; readonly title: string; readonly text: string }> = {}
    for (const doc of FIXED_CORPUS) {
      pages[doc.url] = { url: doc.url, statusCode: 200, title: doc.title, text: doc.text }
    }

    const retriever = new FakeWebSearch((query, maxResults) => {
      const qTokens = new Set(normalizeTokens(query))
      const ranked = FIXED_CORPUS
        .map(doc => ({
          doc,
          score: doc.keywords.filter(keyword => qTokens.has(keyword)).length,
        }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxResults)

      return ranked.map(({ doc }) => ({
        url: doc.url,
        title: doc.title,
        snippet: doc.text,
      }))
    })

    const caps = {
      maxSubQuestions: 3,
      maxDepth: 1,
      maxBreadth: 3,
      maxSourcesPerRun: 4,
      minIndependentSources: 2,
      timeoutMs: 10_000,
    } as const

    booted = await bootDeepResearch({
      config: { ...caps, scholarSources: [] },
      ports: {
        webSearch: retriever,
        webFetch: new FakeWebFetch(pages),
      },
    })

    let passedTasks = 0
    for (let index = 0; index < BROWSECOMP_SUBSET.length; index += 1) {
      const row = BROWSECOMP_SUBSET[index]!
      const report = await booted.deepResearch.run(researchRequest({
        query: row.question,
        seq: index + 1,
        strictCitations: true,
      }))

      // Cap compliance assertions.
      expect(report.stats.subQuestionsPlanned).toBeLessThanOrEqual(caps.maxSubQuestions)
      expect(report.stats.depthReached).toBeLessThanOrEqual(caps.maxDepth)
      expect(report.stats.sourcesRead).toBeLessThanOrEqual(caps.maxSourcesPerRun)
      expect(report.stats.durationMs).toBeLessThanOrEqual(caps.timeoutMs)

      // Evidence, citation verifier, and internal cited-report rubric compliance.
      expect(report.stats.claimsSupported).toBeGreaterThanOrEqual(1)
      expect(report.citationVerification.status).toBe('supported')
      expect(report.rubric.passed).toBe(true)

      const supportedText = report.claims
        .filter(claim => claim.status === 'supported')
        .map(claim => claim.text)
        .join(' ')
      expect(answerRecall(supportedText, row.accept)).toBe(1)
      passedTasks += 1
    }

    expect(passedTasks).toBe(BROWSECOMP_SUBSET.length)
  })
})
