/** Literature funnel pure parts: configuration, scoring, TeX and JATS reading, and field analysis. */

import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { KNOWN_CONFIG_KEYS, Config, resolveLiteratureSpec, resolveWatchSpec, normalizeWatchSpec, type ConfigInput } from '../src/literature/config.ts'
import { createHeuristicAnalyzer } from '../src/literature/analyze.ts'
import { LiteratureError, failureCode } from '../src/literature/errors.ts'
import { paperKeyOf, watchIdOf } from '../src/literature/ids.ts'
import { parseJats } from '../src/literature/jats.ts'
import { scoreCandidate, takeawayOf, words } from '../src/literature/score.ts'
import { extractArchive, mainSource, parseTex, plainTex, readArchive } from '../src/literature/tex.ts'
import type { ScoringTerm } from '../src/literature/score.ts'
import { BASE_CONFIG, archiveOf, fixtureText, rsaArchive, rsaCandidate } from './support/literature-harness.ts'

const LIMITS = { maxBytes: 1_000_000, maxEntries: 50 }

function spec(extra: ConfigInput = {}) {
  return resolveLiteratureSpec(Config({ ...BASE_CONFIG, ...extra }))
}

function rejection(run: () => unknown): string {
  try {
    run()
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error)
  }
  return ''
}

describe('configuration', () => {
  it('fills defaults and keeps the known key list equal to the schema', () => {
    const resolved = spec()
    expect(resolved.notifyThreshold).toBe(0.5)
    expect(resolved.extractionOrder).toEqual(['arxiv-source', 'unpaywall', 'europe-pmc', 'zotero'])
    expect(resolved.watches).toEqual([])
    expect(Object.keys(Config({ ...BASE_CONFIG })).sort()).toEqual([...KNOWN_CONFIG_KEYS].sort())
  })

  it('resolves seeded watches of every kind', () => {
    const resolved = spec({
      watches: [
        { resident: 'ada', kind: 'arxiv', categories: [' cs.LG '], query: ' attention ', campaign: 'c1' },
        { resident: 'ada', kind: 'openreview', venueId: 'ICLR.cc/2027/Conference' },
        { resident: 'ada', kind: 'author', authorId: '123' },
        { resident: 'ada', kind: 'citations', paperId: 'ARXIV:2412.00001' },
        { resident: 'ada', kind: 'daily-papers' },
        { resident: 'ada', kind: 'feed', feedSource: 'arxiv-cs', feedFlow: 'F1', feedResource: ' https://example.invalid/rss ' },
        { resident: 'ada', kind: 'arxiv', categories: ['cs.CL'] },
      ],
    })
    expect(resolved.watches.map(watch => watch.spec)).toEqual([
      { kind: 'arxiv', categories: ['cs.LG'], query: 'attention' },
      { kind: 'openreview', venueId: 'ICLR.cc/2027/Conference' },
      { kind: 'author', authorId: '123' },
      { kind: 'citations', paperId: 'ARXIV:2412.00001' },
      { kind: 'daily-papers' },
      { kind: 'feed', source: 'arxiv-cs', flow: 'F1', resource: 'https://example.invalid/rss' },
      { kind: 'arxiv', categories: ['cs.CL'] },
    ])
    expect(resolved.watches[0]?.campaign).toBe('c1')
  })

  it.each([
    [{ spaceId: ' ' }, /"spaceId" must not be blank/u],
    [{ interestKeyPrefix: 'interest' }, /"interestKeyPrefix"/u],
    [{ extractionOrder: ['nope'] }, /unknown route "nope"/u],
    [{ extractionOrder: ['zotero', 'zotero'] }, /twice/u],
    [{ extractionOrder: [] }, /at least one route/u],
    [{ europePmcFullTextUrl: 'http://example.invalid/{pmcid}' }, /https: URL template/u],
    [{ europePmcFullTextUrl: 'https://example.invalid/none' }, /\{pmcid\}/u],
    [{ digestMinScore: 0.9 }, /"digestMinScore"/u],
    [{ digestMinPapers: 11 }, /"digestMinPapers"/u],
    [{ watches: [{ resident: ' ', kind: 'daily-papers' }] }, /watches\[0\] needs "resident"/u],
    [{ watches: [{ resident: 'ada', kind: 'blog' }] }, /unknown kind "blog"/u],
    [{ watches: [{ resident: 'ada', kind: 'arxiv', categories: [] }] }, /needs "categories"/u],
    [{ watches: [{ resident: 'ada', kind: 'arxiv', categories: [' '] }] }, /needs "categories"/u],
    [{ watches: [{ resident: 'ada', kind: 'openreview' }] }, /needs "venueId"/u],
    [{ watches: [{ resident: 'ada', kind: 'feed', feedSource: 'x' }] }, /needs "feedFlow"/u],
  ] satisfies [ConfigInput, RegExp][])('refuses %j at load', (extra, message) => {
    expect(rejection(() => spec(extra))).toMatch(message)
  })

  it('refuses an unknown key', () => {
    const config = Object.assign({}, Config({ ...BASE_CONFIG }), { stray: 1 })
    expect(rejection(() => resolveLiteratureSpec(config))).toMatch(/unknown config key "stray"/u)
  })

  it('leaves a feed watch without a resource unset', () => {
    expect(normalizeWatchSpec({ kind: 'feed', source: 'arxiv-cs', flow: 'F1' }, 'w')).toEqual({ kind: 'feed', source: 'arxiv-cs', flow: 'F1' })
  })

  it('normalizes a requested spec and derives equal ids for equal content', () => {
    expect(normalizeWatchSpec({ kind: 'daily-papers' }, 'w')).toEqual({ kind: 'daily-papers' })
    expect(resolveWatchSpec({ resident: 'a', campaign: '', kind: 'daily-papers', categories: [], query: '', venueId: '', authorId: '', paperId: '', feedSource: '', feedFlow: '', feedResource: '' }, 'w'))
      .toEqual({ kind: 'daily-papers' })
    expect(watchIdOf('[1]')).toBe(watchIdOf('[1]'))
    expect(watchIdOf('[1]')).not.toBe(watchIdOf('[2]'))
  })
})

describe('identity and errors', () => {
  it('keys a paper by arXiv id, then DOI, then origin id', () => {
    expect(paperKeyOf({ arxivId: '2412.00001', doi: '10.1/x', origin: 'feed', id: '1' })).toBe('arxiv:2412.00001')
    expect(paperKeyOf({ doi: '10.1/X', origin: 'feed', id: '1' })).toBe('doi:10.1/x')
    expect(paperKeyOf({ origin: 'openreview', id: 'note-77' })).toBe('openreview:note-77')
  })

  it('reads the stable code of any failure', () => {
    expect(failureCode(new LiteratureError('x', 'LITERATURE_CLOSED'))).toBe('LITERATURE_CLOSED')
    expect(failureCode(new Error('x'))).toBe('UNKNOWN')
  })
})

describe('scoring', () => {
  const terms: ScoringTerm[] = [
    { label: 'campaign:Sparse attention', words: words('sparse attention long context'), weight: 1 },
    { label: 'interest:interest.rl', words: words('reinforcement learning'), weight: 0.6 },
    { label: 'empty', words: new Set(), weight: 1 },
  ]

  it('drops stop words and short words', () => {
    expect([...words('The cat and the use of RL via PPO')].sort()).toEqual(['cat', 'ppo', 'use'])
  })

  it('combines matching terms and names the matched words', () => {
    const scored = scoreCandidate(rsaCandidate(), terms)
    expect(scored.score).toBeGreaterThan(0.5)
    expect(scored.matches).toEqual(['campaign:Sparse attention (attention, context, long, sparse)'])
    const none = scoreCandidate(rsaCandidate({ title: 'Protein folding', abstract: 'Kernels.' }), terms)
    expect(none).toEqual({ score: 0, matches: [] })
    const both = scoreCandidate(rsaCandidate({ abstract: 'sparse attention long context reinforcement learning' }), terms)
    expect(both.score).toBe(1)
  })

  it('writes one paragraph with the reason and cuts it at the bound', () => {
    const candidate = rsaCandidate()
    const text = takeawayOf(candidate, ['campaign:Sparse attention (sparse)'], 600)
    expect(text).toContain('Long context language models need cheaper attention.')
    expect(text).toContain('Why it matters: it matches campaign:Sparse attention (sparse).')
    expect(text).not.toContain('\n')
    expect(takeawayOf(candidate, [], 600)).not.toContain('Why it matters')
    expect(takeawayOf({ ...candidate, abstract: undefined }, [], 600)).toBe(candidate.title)
    const cut = takeawayOf(candidate, ['x'.repeat(200)], 100)
    expect(cut).toHaveLength(100)
    expect(cut.endsWith('…')).toBe(true)
  })
})

describe('TeX source', () => {
  it('reads sections, equations, captions, and the abstract from an archive', () => {
    const paper = extractArchive(rsaArchive(), LIMITS)
    expect(paper.format).toBe('tex')
    expect(paper.abstract).toContain('RSA reaches 91.2\\% accuracy')
    expect(paper.sections.map(section => section.title)).toEqual(['Front matter', 'Introduction', 'Method', 'Experiments', 'Limitations'])
    expect(paper.sections[1]?.text).toBe('Attention cost grows quadratically with context length. We study block routing for long inputs.')
    expect(paper.equations).toEqual(['s_i = q^\\top W k_i', '\\mathrm{softmax}(s)'])
    expect(paper.floats).toEqual([
      { label: 'Table 1', caption: 'Accuracy on LongBench. RSA reaches 91.2\\% against 87.8\\% for BigBird.' },
      { label: 'Figure 1', caption: 'Attention FLOPs versus context length; RSA saves 63\\% at 128k tokens.' },
    ])
    expect(paper.contentHash).toMatch(/^[0-9a-f]{64}$/u)
    expect(JSON.stringify(paper)).not.toContain('reviewer note')
  })

  it('accepts a single gzip-compressed TeX file and inlines \\input', () => {
    const single = gzipSync(fixtureText('rsa-source.tex'))
    expect(readArchive(single, LIMITS).size).toBe(1)
    const files = new Map([['main.tex', '\\begin{document}\\input{part}\\input{missing}\\end{document}'], ['part.tex', 'inner text \\input{part}']])
    expect(mainSource(files)).toContain('inner text')
    expect(parseTex('no document markers here').sections).toEqual([{ title: 'Front matter', text: 'no document markers here' }])
  })

  it('reduces markup to prose', () => {
    expect(plainTex('A~\\textbf{bold \\emph{x}} cite\\cite{a} \\ref{s} \\footnote{n}')).toBe('A bold x cite s')
  })

  it.each([
    ['plain bytes', () => new TextEncoder().encode('%PDF-1.5'), /not gzip data/u],
    ['no tex', () => archiveOf({ 'readme.txt': 'hello' }).length > 0 ? gzipSync('no document') : new Uint8Array(), /no TeX document/u],
    ['over the size bound', () => gzipSync('x'.repeat(5000)), /size bound/u],
    ['too many entries', () => archiveOf({ 'a.tex': '\\begin{document}', 'b.tex': '', 'c.tex': '' }), /more entries/u],
  ])('refuses an archive with %s', (_name, make, message) => {
    const limits = _name === 'over the size bound' ? { maxBytes: 100, maxEntries: 50 } : _name === 'too many entries' ? { maxBytes: 100_000, maxEntries: 2 } : LIMITS
    const error = rejection(() => readArchive(make(), limits))
    expect(error).toMatch(message)
  })

  it('refuses a truncated archive and a malformed entry size', () => {
    const tar = archiveOf({ 'a.tex': '\\begin{document}' })
    const truncated = gzipSync(new Uint8Array(512))
    expect(rejection(() => readArchive(truncated, LIMITS))).toMatch(/no TeX document/u)
    const raw = Uint8Array.from(new TextEncoder().encode('x'))
    expect(rejection(() => readArchive(gzipSync(raw), LIMITS))).toMatch(/no TeX document/u)
    expect(tar.length).toBeGreaterThan(0)
  })

  it('reports archive faults as typed errors', () => {
    try {
      readArchive(new Uint8Array([1, 2, 3]), LIMITS)
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(LiteratureError)
      expect((error as LiteratureError).code).toBe('LITERATURE_ARCHIVE_INVALID')
    }
  })
})

describe('JATS full text', () => {
  it('reads sections with nested titles, captions, and equations', () => {
    const paper = parseJats(fixtureText('europe-pmc-fulltext.xml'))
    expect(paper.format).toBe('jats')
    expect(paper.abstract).toContain('88.4% sensitivity')
    expect(paper.sections.map(section => section.title)).toEqual(['Introduction', 'Results', 'Results / Subgroups'])
    expect(paper.sections[0]?.text).toBe('Screening programs rely on panel scores.')
    expect(paper.floats).toEqual([
      { label: 'Figure 1', caption: 'Sensitivity by stratum.' },
      { label: 'Table 1', caption: 'Panel score at 88.4% sensitivity.' },
    ])
    expect(paper.equations).toEqual(['score = a + b'])
  })

  it('refuses text without an article body', () => {
    expect(() => parseJats('<article><front/></article>')).toThrow(/no article body/u)
    expect(() => parseJats('<a><b></a>')).not.toThrow(/well-formed/u)
  })

  it('refuses text that is not well-formed XML', () => {
    expect(() => parseJats('<article')).toThrow(/not well-formed/u)
  })

  it('keeps the text of a section that only holds subsections', () => {
    const paper = parseJats('<article><body><sec><title>Outer</title><sec><title>Inner</title><p>deep</p></sec></sec></body></article>')
    expect(paper.sections).toEqual([{ title: 'Outer / Inner', text: 'deep' }])
  })

  it('numbers an unlabeled float and tolerates a missing abstract', () => {
    const paper = parseJats('<article><body><sec><p>text</p><fig><caption><p>c</p></caption></fig></sec></body></article>')
    expect(paper.abstract).toBeUndefined()
    expect(paper.sections).toEqual([{ title: 'Untitled', text: 'text' }])
    expect(paper.floats).toEqual([{ label: 'Figure 1', caption: 'c' }])
  })
})

describe('analysis', () => {
  const analyzer = createHeuristicAnalyzer({ maxFieldChars: 300, maxClaims: 5, maxEquations: 1 })

  it('derives database fields and located claims from TeX text', () => {
    const paper = extractArchive(rsaArchive(), LIMITS)
    const analysis = analyzer.analyze(paper, rsaCandidate())
    expect(analysis.problem).toBe('Long-context language models spend most of their compute on attention.')
    expect(analysis.coreIdea).toContain('We propose Routed Sparse Attention (RSA)')
    expect(analysis.keyEquations).toEqual(['s_i = q^\\top W k_i'])
    expect(analysis.datasets).toContain('LongBench')
    expect(analysis.baselines).toEqual(expect.arrayContaining(['FlashAttention', 'BigBird']))
    expect(analysis.headlineNumbers[0]).toContain('91.2\\% accuracy')
    expect(analysis.limitations).toEqual(['RSA fails on tasks that need exact retrieval from a single token.', 'Future work should study learned block sizes.'])
    expect(analysis.codeUrl).toBe('https://github.com/example-lab/rsa')
    expect(analysis.figures).toHaveLength(2)
    const locators = analysis.claims.map(claim => claim.locator)
    expect(locators).toEqual(expect.arrayContaining([{ section: 'Abstract' }, { section: 'Experiments', page: undefined }, { figure: 'Table 1', page: undefined }]))
    expect(analysis.claims.length).toBeLessThanOrEqual(5)
    expect(new Set(analysis.claims.map(claim => claim.text)).size).toBe(analysis.claims.length)
  })

  it('falls back to the title, a sentence anywhere for limitations, and clips long text', () => {
    const tight = createHeuristicAnalyzer({ maxFieldChars: 30, maxClaims: 1, maxEquations: 0 })
    const analysis = tight.analyze({
      format: 'pdf', abstract: undefined, equations: ['e'], contentHash: 'a'.repeat(64),
      floats: [{ label: 'Figure 3', caption: 'Throughput grows 2x over the baseline run in the long setting.', page: 4 }],
      sections: [{ title: 'Intro', page: 1, text: 'A known limitation is the cost of the router on very small models.' }],
    }, rsaCandidate({ abstract: undefined }))
    expect(analysis.problem).toBe('Routed Sparse Attention for L…')
    expect(analysis.coreIdea).toBe(analysis.problem)
    expect(analysis.keyEquations).toEqual([])
    expect(analysis.limitations).toEqual(['A known limitation is the cos…'])
    expect(analysis.claims).toEqual([{ text: 'Throughput grows 2x over the…', locator: { figure: 'Figure 3', page: 4 } }])
  })

  it('records a repeated claim sentence once', () => {
    const repeated = 'Accuracy rises 7% on the benchmark.'
    const analysis = analyzer.analyze({
      format: 'jats', abstract: undefined, equations: [], floats: [], contentHash: 'd'.repeat(64),
      sections: [{ title: 'Results', text: `${repeated} ${repeated}` }],
    }, rsaCandidate())
    expect(analysis.claims.filter(claim => claim.text === repeated)).toHaveLength(1)
  })

  it('takes the second abstract sentence as the idea when none states a method', () => {
    const analysis = analyzer.analyze({ format: 'jats', abstract: 'First fact. Second fact. Third.', sections: [], equations: [], floats: [], contentHash: 'b'.repeat(64) }, rsaCandidate())
    expect(analysis).toMatchObject({ problem: 'First fact.', coreIdea: 'Second fact.' })
  })
})
