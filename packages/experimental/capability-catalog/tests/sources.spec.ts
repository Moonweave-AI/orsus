import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CatalogEntry } from '@moonweaveai/cantilune-experimental-environment-images'
import { BenchRunId, type BenchRunRecord } from '@moonweaveai/cantilune-experimental-bench'
import type { MarketIndexSummary, MarketListingEntry, MarketListingVersion, MarketQuery, MarketSearchResult } from '@moonweaveai/cantilune-plugin-market'
import type { SkillSummary } from '@moonweaveai/cantilune-skill'
import { afterEach, describe, expect, it } from 'vitest'
import {
  benchEvaluator,
  CapabilityError,
  imagesSource,
  marketSource,
  packsSource,
  skillsSource,
  type CapabilityEvaluator,
  type MarketPort,
} from '../src/index.ts'

const signal = new AbortController().signal

function version(overrides: Partial<MarketListingVersion> = {}): MarketListingVersion {
  return {
    version: '1.0.0',
    publishTimestamp: 1,
    source: { type: 'npm' },
    engines: {},
    install: { spec: 'pkg@1.0.0' },
    compatibility: { compatible: true },
    osSupported: true,
    trust: 'unsigned',
    riskTags: [],
    ...overrides,
  }
}

function plugin(name: string, overrides: Partial<MarketListingEntry> = {}): MarketListingEntry {
  const first = version()
  return {
    name,
    metadata: { keywords: [], labels: [], sortKeys: {} },
    versions: [first],
    defaultVersion: first.version,
    installation: { status: 'not-installed' },
    ...overrides,
  }
}

function withoutDefaultVersion(entry: MarketListingEntry): MarketListingEntry {
  const { defaultVersion: _dropped, ...rest } = entry
  return rest
}

function page(entries: MarketListingEntry[], nextOffset: number | null, fetchedAt = 10): MarketSearchResult {
  return { url: 'https://market.example.test/index.json', title: 'Market', metadata: { categories: {}, labels: {}, sortKeys: {} }, fetchedAt, entries, total: entries.length, nextOffset }
}

function marketPort(
  indexes: MarketIndexSummary[],
  answer: (url: string, query: MarketQuery) => MarketSearchResult | Error,
): MarketPort & { queries: MarketQuery[] } {
  const queries: MarketQuery[] = []
  return {
    queries,
    listIndexes: () => indexes,
    search: (url, query) => {
      queries.push(query)
      const result = answer(url, query)
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
    },
  }
}

describe('marketSource', () => {
  it('builds plugin entries from the default version of every page of every index', async () => {
    const signed = version({
      version: '2.0.0',
      source: { type: 'git', url: 'https://github.com/acme/tool', commit: 'b'.repeat(40) },
      trust: 'verified',
      install: { spec: `git+https://github.com/acme/tool.git#${'b'.repeat(40)}`, registry: 'https://registry.example.test/' },
      permissions: { effect: 'write', domains: ['api.acme.example'], dataDestinations: ['model-provider'], secrets: true },
      permissionsSignature: { publisher: 'acme', algorithm: 'ed25519', value: 'AAAA' },
    })
    const unsigned = version({ permissions: { effect: 'read', domains: [], dataDestinations: [], secrets: false } })
    const first = page([
      plugin('@acme/tool', { versions: [signed], defaultVersion: '2.0.0', description: { en: 'Acme tool', fr: 'Outil' }, author: 'Acme' }),
      plugin('plain', { versions: [unsigned], description: 'Plain', author: 'someone' }),
    ], 2)
    const second = page([plugin('bare'), withoutDefaultVersion(plugin('stale'))], null, 10)
    const port = marketPort([{ url: 'https://market.example.test/index.json' }], (_url, query) => (query.offset === 0 ? first : second))
    const reading = await marketSource(port).read(signal)
    expect(reading.entries).toEqual([
      {
        id: 'plugin:@acme/tool@2.0.0', kind: 'plugin', name: '@acme/tool', description: 'Acme tool', publisher: 'acme', publisherEvidence: 'signature',
        version: '2.0.0', digest: `git:${'b'.repeat(40)}`,
        installTarget: { spec: `git+https://github.com/acme/tool.git#${'b'.repeat(40)}`, registry: 'https://registry.example.test/' }, permissions: ['effect:write', 'secrets', 'data:model-provider'], network: ['api.acme.example'],
        credentials: ['secret-store'], costNotes: '',
      },
      {
        id: 'plugin:plain@1.0.0', kind: 'plugin', name: 'plain', description: 'Plain', publisher: 'someone', publisherEvidence: 'none',
        version: '1.0.0', digest: undefined, installTarget: { spec: 'pkg@1.0.0' }, permissions: ['effect:read', 'unverified'], network: [], credentials: [], costNotes: '',
      },
      {
        id: 'plugin:bare@1.0.0', kind: 'plugin', name: 'bare', description: '', publisher: 'unknown', publisherEvidence: 'none',
        version: '1.0.0', digest: undefined, installTarget: { spec: 'pkg@1.0.0' }, permissions: ['undeclared'], network: [], credentials: [], costNotes: '',
      },
    ])
    expect(reading.rejected).toEqual([{ item: 'index 1 stale', reason: 'no version is compatible with this installation' }])
    expect(port.queries.map(query => [query.offset, query.fetchedAt])).toEqual([[0, undefined], [2, 10]])
  })

  it('takes the publisher of an entry on trust only from a verified signature, whatever the author field claims', async () => {
    const claim = (trust: MarketListingVersion['trust']) => plugin(`claimed-${trust}`, {
      author: 'cantilune',
      versions: [version({ trust, permissions: { effect: 'read', domains: [], dataDestinations: [], secrets: false },
        permissionsSignature: { publisher: 'acme', algorithm: 'ed25519', value: 'AAAA' } })],
    })
    const port = marketPort([{ url: 'https://market.example.test/index.json' }],
      () => page(['unsigned', 'unknown-publisher', 'invalid', 'verified'].map(trust => claim(trust as MarketListingVersion['trust'])), null))
    const { entries } = await marketSource(port).read(signal)
    expect(entries.map(entry => [entry.name, entry.publisher, entry.publisherEvidence])).toEqual([
      ['claimed-unsigned', 'cantilune', 'none'],
      ['claimed-unknown-publisher', 'cantilune', 'none'],
      ['claimed-invalid', 'cantilune', 'none'],
      ['claimed-verified', 'acme', 'signature'],
    ])
  })

  it('rejects an unusable or failing index as one item and fails only when every index failed', async () => {
    const port = marketPort(
      [{ url: 'https://one.example.test/i.json', error: 'bad' }, { url: 'https://two.example.test/i.json' }, { url: 'https://three.example.test/i.json' }],
      url => url.startsWith('https://two') ? page([plugin('ok')], null) : Object.assign(new Error('boom'), { code: 'plugin-market/fetch-failed' }),
    )
    const reading = await marketSource(port).read(signal)
    expect(reading.entries.map(entry => entry.name)).toEqual(['ok'])
    expect(reading.rejected).toEqual([
      { item: 'index 1', reason: 'the configured index address is unusable' },
      { item: 'index 3', reason: 'the index could not be read (plugin-market/fetch-failed)' },
    ])
    const down = marketPort([{ url: 'https://a.example.test/i.json' }, { url: 'https://b.example.test/i.json' }], () => new Error('no code'))
    const error = await marketSource(down).read(signal).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ code: 'CAPABILITY_SOURCE_UNREACHABLE' })
    const reading2 = await marketSource(marketPort([], () => new Error('unused'))).read(signal)
    expect(reading2).toEqual({ entries: [], rejected: [] })
  })

  it('rethrows the abort reason when the signal fires during a read', async () => {
    const controller = new AbortController()
    const reason = new CapabilityError('slow', 'CAPABILITY_SOURCE_TIMEOUT')
    const port = marketPort([{ url: 'https://a.example.test/i.json' }], () => { controller.abort(reason); return new Error('aborted') })
    expect(await marketSource(port).read(controller.signal).catch((cause: unknown) => cause)).toBe(reason)
  })

  it('stops paging when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new CapabilityError('closed', 'CAPABILITY_CLOSED'))
    const port = marketPort([{ url: 'https://a.example.test/i.json' }], () => page([plugin('never')], null))
    const reading = await marketSource(port).read(controller.signal).catch((cause: unknown) => cause)
    expect(port.queries).toHaveLength(0)
    expect(reading).toMatchObject({ code: 'CAPABILITY_CLOSED' })
  })
})

function skill(name: string, overrides: Partial<SkillSummary> = {}): SkillSummary {
  return { name, description: `Skill ${name}`, invocation: { modelInvocable: true, userInvocable: true }, source: 'project-dsh', provider: 'fs', ...overrides }
}

describe('skillsSource', () => {
  it('lists local skills and third-party skills with their publication facts', async () => {
    const reading = await skillsSource({
      snapshot: () => Promise.resolve({
        complete: true,
        skills: [
          skill('local-one', { allowedTools: ['Bash', 'Read'] }),
          skill('vendor-two', { source: 'custom', publication: { publisher: 'vendor', version: '3.1.0', digest: `sha256:${'c'.repeat(64)}` } }),
        ],
      }),
    }).read(signal)
    expect(reading.entries).toEqual([
      { id: 'skill:local-one@local', kind: 'skill', name: 'local-one', description: 'Skill local-one', publisher: 'local:project-dsh', publisherEvidence: 'none', version: 'local', digest: undefined, permissions: ['tool:Bash', 'tool:Read'], network: [], credentials: [], costNotes: '' },
      { id: 'skill:vendor-two@3.1.0', kind: 'skill', name: 'vendor-two', description: 'Skill vendor-two', publisher: 'vendor', publisherEvidence: 'none', version: '3.1.0', digest: `sha256:${'c'.repeat(64)}`, permissions: [], network: [], credentials: [], costNotes: '' },
    ])
    expect(reading.rejected).toEqual([])
  })

  it('fails as incomplete when skill discovery did not finish, and passes the signal on', async () => {
    let seen: AbortSignal | undefined
    const source = skillsSource({
      snapshot: (options) => {
        seen = options.signal
        return Promise.resolve({ complete: false, skills: [] })
      },
    })
    expect(await source.read(signal).catch((cause: unknown) => cause)).toMatchObject({ code: 'CAPABILITY_SOURCE_INCOMPLETE' })
    expect(seen).toBe(signal)
  })
})

describe('imagesSource', () => {
  it('lists the digest-pinned images with their index digest', async () => {
    const image: CatalogEntry = {
      name: 'env-core',
      ref: `cantilune/env-core@sha256:${'d'.repeat(64)}`,
      version: '0.1.0',
      platforms: {
        'linux/arm64': { digest: `sha256:${'e'.repeat(64)}`, sbom: { path: 'a.json', sha256: 'f'.repeat(64) } },
        'linux/amd64': { digest: `sha256:${'1'.repeat(64)}`, sbom: { path: 'b.json', sha256: '2'.repeat(64) } },
      },
      recipeDigest: '3'.repeat(64),
      buildDate: '2026-12-04T00:00:00.000Z',
      lazyServices: [],
    }
    const reading = await imagesSource({ list: () => [image] }).read(signal)
    expect(reading.entries).toEqual([{
      id: 'environment-image:env-core@0.1.0', kind: 'environment-image', name: 'env-core',
      description: 'Environment image env-core for linux/amd64, linux/arm64', publisher: 'cantilune', publisherEvidence: 'catalog', version: '0.1.0',
      digest: `sha256:${'d'.repeat(64)}`, permissions: ['runs-in-environment'], network: [], credentials: [], costNotes: '',
    }])
  })
})

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function packDirectory(name: string, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'capability-pack-'))
  directories.push(root)
  const directory = join(root, name)
  await mkdir(join(directory, 'eval'), { recursive: true })
  for (const [file, text] of Object.entries(files)) await writeFile(join(directory, file), text)
  return directory
}

const PACKAGE = JSON.stringify({ name: '@moonweaveai/cantilune-experimental-pack-finance', version: '0.3.0', description: 'Finance research pack' })
const MANIFEST = (image: string, suite = 'pack-finance'): string => JSON.stringify({
  suite, version: '1', image, setup: '', tasks: 'tasks.json', costPerTaskUsd: 0.25,
  thresholds: { minPassRate: 0.8, maxCostUsd: 5 },
})

describe('packsSource', () => {
  it('reads package and evaluation manifests, pins the image digest, and attaches the verdict', async () => {
    const pinned = await packDirectory('pack-finance', {
      'package.json': PACKAGE,
      'eval/manifest.json': MANIFEST(`cantilune/pack-finance@sha256:${'9'.repeat(64)}`),
    })
    const scaffold = await packDirectory('pack-law', {
      'package.json': JSON.stringify({ name: 'pack-law', version: '0.0.1' }),
      'eval/manifest.json': MANIFEST(`cantilune/pack-law@sha256:${'0'.repeat(64)}`, 'pack-law'),
    })
    const verdict: CapabilityEvaluator = { suite: 'pack-finance', runId: 'run-1', packVersion: '0.3.0', passed: true, passRate: 0.9, failures: [] }
    const asked: unknown[] = []
    const reading = await packsSource([pinned, scaffold], (pack) => { asked.push(pack); return pack.suite === 'pack-finance' ? verdict : undefined }).read(signal)
    expect(asked).toEqual([
      { suite: 'pack-finance', version: '0.3.0', thresholds: { minPassRate: 0.8, maxCostUsd: 5 } },
      { suite: 'pack-law', version: '0.0.1', thresholds: { minPassRate: 0.8, maxCostUsd: 5 } },
    ])
    expect(reading.entries).toEqual([
      {
        id: 'pack:@moonweaveai/cantilune-experimental-pack-finance@0.3.0', kind: 'pack', name: '@moonweaveai/cantilune-experimental-pack-finance',
        description: 'Finance research pack', publisher: 'moonweaveai', publisherEvidence: 'none', version: '0.3.0', digest: `sha256:${'9'.repeat(64)}`,
        permissions: ['runs-in-environment'], network: [], credentials: [], costNotes: 'Evaluation costs up to 0.25 USD per task.', evaluator: verdict,
      },
      {
        id: 'pack:pack-law@0.0.1', kind: 'pack', name: 'pack-law', description: '', publisher: 'unknown', publisherEvidence: 'none', version: '0.0.1', digest: undefined,
        permissions: ['runs-in-environment'], network: [], credentials: [], costNotes: 'Evaluation costs up to 0.25 USD per task.',
      },
    ])
  })

  it('rejects a directory per file problem without naming a Host path', async () => {
    const missing = await packDirectory('pack-missing', {})
    const notJson = await packDirectory('pack-notjson', { 'package.json': '{' })
    const badField = await packDirectory('pack-badfield', { 'package.json': JSON.stringify({ name: 'x' }) })
    const noManifest = await packDirectory('pack-nomanifest', { 'package.json': PACKAGE })
    const badManifest = await packDirectory('pack-badmanifest', {
      'package.json': PACKAGE,
      'eval/manifest.json': JSON.stringify({ suite: 'pack-finance', image: 'x', costPerTaskUsd: 1, thresholds: { minPassRate: 2, maxCostUsd: 1 } }),
    })
    const reading = await packsSource([missing, notJson, badField, noManifest, badManifest], () => undefined).read(signal)
    expect(reading.entries).toEqual([])
    expect(reading.rejected).toEqual([
      { item: 'pack-missing', reason: 'package.json cannot be read' },
      { item: 'pack-notjson', reason: 'package.json is not valid JSON' },
      { item: 'pack-badfield', reason: 'package.json field "version" is missing or has the wrong type or range' },
      { item: 'pack-nomanifest', reason: 'eval/manifest.json cannot be read' },
      { item: 'pack-badmanifest', reason: 'eval/manifest.json field "thresholds.minPassRate" is missing or has the wrong type or range' },
    ])
    expect(JSON.stringify(reading.rejected)).not.toContain(tmpdir())
  })
})

function run(overrides: Partial<BenchRunRecord>): BenchRunRecord {
  return {
    id: BenchRunId('run-a'), suite: 'pack-finance', suiteVersion: '1', preset: 'p', model: 'm', packVersion: '0.3.0', status: 'complete',
    startedAt: 1, taskCount: 4, executed: 4, passed: 4, passRate: 1, costUsd: 1, estimateUsd: 1, durationMs: 1, ...overrides,
  }
}

describe('benchEvaluator', () => {
  const pack = { suite: 'pack-finance', version: '0.3.0', thresholds: { minPassRate: 0.8, maxCostUsd: 5 } }

  it('judges the latest finished run of the suite and version against the thresholds', () => {
    const filters: unknown[] = []
    const runs = [run({ id: BenchRunId('run-1'), passRate: 0.5, passed: 2 }), run({ id: BenchRunId('run-2'), passRate: 0.95 }), run({ id: BenchRunId('run-3'), status: 'running' })]
    const verdict = benchEvaluator(() => ({ listRuns: (filter) => { filters.push(filter); return runs } }))(pack)
    expect(filters).toEqual([{ suite: 'pack-finance', packVersion: '0.3.0' }])
    expect(verdict).toEqual({ suite: 'pack-finance', runId: 'run-2', packVersion: '0.3.0', passed: true, passRate: 0.95, failures: [] })
  })

  it('reports a failing verdict with its reasons, and nothing without a run or without bench', () => {
    const capped = run({ status: 'capped', passRate: 0.4, costUsd: 9 })
    const verdict = benchEvaluator(() => ({ listRuns: () => [capped] }))(pack)
    expect(verdict?.passed).toBe(false)
    expect(verdict?.failures).toHaveLength(3)
    expect(benchEvaluator(() => ({ listRuns: () => [run({ status: 'running' })] }))(pack)).toBeUndefined()
    expect(benchEvaluator(() => undefined)(pack)).toBeUndefined()
  })
})
