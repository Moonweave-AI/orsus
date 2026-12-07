import { generateKeyPairSync, sign } from 'node:crypto'
import { Context, Service } from '@moonweaveai/cordis'
import { permissionsSigningPayload } from '@moonweaveai/cantilune-package-manifest'
import type { MarketSource } from '@moonweaveai/cantilune-plugin-market-index'
import { remoteErrorOf } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import PluginMarket, { type MarketQuery } from '../src/index.ts'
import { parseIndexBody } from '../src/parse.ts'
import { importPublisherKeys } from '@moonweaveai/cantilune-plugin-manager/signature'
import { marketSigningPayload, riskTagsOf, trustOf } from '../src/trust.ts'
import { rankPlugins } from '../src/rank.ts'

vi.mock('../src/parse-thread.ts', () => ({
  parseIndexInWorker: async (body: Uint8Array, url: string) => await Promise.resolve(parseIndexBody(body, url)),
}))

const URL_A = 'https://market.example/index.json'
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')
const spki = (key: typeof publicKey): string => key.export({ format: 'der', type: 'spki' }).toString('base64')
const PUBLISHERS = { acme: spki(publicKey) }

afterEach(() => { vi.unstubAllGlobals() })

const WRITE = { effect: 'write', domains: ['api.example'], dataDestinations: ['api.example'], secrets: true }
const READ = { effect: 'read', domains: [], dataDestinations: [], secrets: false }

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)
const NPM_SOURCE: MarketSource = { type: 'npm' }

function signed(
  name: string,
  version: string,
  permissions: typeof WRITE,
  key = privateKey,
  publisher = 'acme',
  source: MarketSource = NPM_SOURCE,
) {
  const payload = marketSigningPayload(name, { version, source, permissions: { ...permissions, effect: permissions.effect as 'read' | 'write' } })
  return { source, permissions, permissionsSignature: { publisher, algorithm: 'ed25519' as const, value: sign(null, Buffer.from(payload), key).toString('base64') } }
}

function plugin(name: string, extra: Record<string, unknown> = {}, release: Record<string, unknown> = {}) {
  return { name, ...extra, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' }, ...release }] }
}

async function mount(plugins: unknown[], publishers: Record<string, string> = PUBLISHERS) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  class Manager extends Service {
    constructor(inner: Context) { super(inner, 'pluginManager') }
    listBundles() { return Promise.resolve([]) }
    listVersionExemptions() { return { exemptions: {}, warnings: [] } }
  }
  await ctx.plugin(Manager)
  await ctx.plugin(PluginMarket, { indexes: [URL_A], publishers })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ format: 1, title: 'M', plugins })))))
  return ctx.pluginMarket
}

const query = (extra: Partial<MarketQuery> = {}): MarketQuery => ({ sort: { kind: 'index' }, offset: 0, limit: 50, ...extra })

const PLUGINS = [
  plugin('good', {}, signed('good', '1.0.0', WRITE)),
  plugin('quiet', {}, signed('quiet', '1.0.0', READ)),
  plugin('forged', {}, signed('forged', '1.0.0', WRITE, other.privateKey)),
  plugin('stranger', {}, signed('stranger', '1.0.0', WRITE, privateKey, 'nobody')),
  plugin('plain'),
  plugin('mac', {}, { engines: { os: ['darwin'] } }),
]

it('derives trust and risk tags only from a verified signature', async () => {
  const market = await mount(PLUGINS)
  const { entries } = await market.search(URL_A, query())
  const byName = Object.fromEntries(entries.map(entry => [entry.name, entry.versions[0]]))
  expect(byName.good).toMatchObject({ trust: 'verified', riskTags: ['writes', 'network', 'secrets', 'external-data'] })
  expect(byName.quiet).toMatchObject({ trust: 'verified', riskTags: [] })
  expect(byName.forged).toMatchObject({ trust: 'invalid', riskTags: [] })
  expect(byName.stranger).toMatchObject({ trust: 'unknown-publisher', riskTags: [] })
  expect(byName.plain).toMatchObject({ trust: 'unsigned', riskTags: [] })
  expect(byName.mac?.osSupported).toBe(process.platform === 'darwin')
  expect(byName.plain?.osSupported).toBe(true)
})

it('filters by trust result and hides verified risk tags', async () => {
  const market = await mount(PLUGINS)
  const names = async (extra: Partial<MarketQuery>) => (await market.search(URL_A, query(extra))).entries.map(entry => entry.name)
  expect(await names({ trust: ['invalid'] })).toEqual(['forged'])
  expect(await names({ trust: ['verified'], hideRisks: ['secrets'] })).toEqual(['quiet'])
  expect(await names({ hideRisks: ['writes'] })).toEqual(['quiet', 'forged', 'stranger', 'plain', 'mac'])
})

it('fails loud at load for an unusable publisher key', () => {
  expect(() => importPublisherKeys({ bad: 'AAAA' })).toThrow('Publisher "bad" has an unusable public key')
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  expect(() => importPublisherKeys({ rsa })).toThrow('not an ed25519 key')
})

it('reports unsigned for permissions without a signature and no tags without permissions', () => {
  const keys = importPublisherKeys(PUBLISHERS)
  const version = { version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' as const }, engines: {} }
  expect(trustOf('x', { ...version, permissions: { effect: 'read', domains: [], dataDestinations: [], secrets: false } }, keys)).toBe('unsigned')
  expect(riskTagsOf({ effect: 'read', domains: [], dataDestinations: [], secrets: false })).toEqual([])
})

it('binds publisher signatures to the install source and git digest and rejects bare permissions signatures', () => {
  const keys = importPublisherKeys(PUBLISHERS)
  const gitSource: MarketSource = { type: 'git', url: 'https://github.com/acme/plugin.git', commit: COMMIT_A, path: 'packages/plugin' }
  const gitRelease = signed('git-plugin', '1.0.0', WRITE, privateKey, 'acme', gitSource)
  const baseVersion = { version: '1.0.0', publishTimestamp: 1, engines: {}, ...gitRelease, permissions: { ...WRITE, effect: 'write' as const } }
  expect(trustOf('git-plugin', baseVersion, keys)).toBe('verified')

  // Swapping commit (digest), repo URL, subdirectory path, or source type invalidates the signature.
  expect(trustOf('git-plugin', { ...baseVersion, source: { ...gitSource, commit: COMMIT_B } }, keys)).toBe('invalid')
  expect(trustOf('git-plugin', { ...baseVersion, source: { ...gitSource, url: 'https://github.com/evil/plugin.git' } }, keys)).toBe('invalid')
  expect(trustOf('git-plugin', { ...baseVersion, source: { ...gitSource, path: 'packages/other' } }, keys)).toBe('invalid')
  expect(trustOf('git-plugin', { ...baseVersion, source: { type: 'npm' } }, keys)).toBe('invalid')

  // Swapping an npm registry invalidates an npm-bound signature.
  const npmRelease = signed('npm-plugin', '1.0.0', READ, privateKey, 'acme', { type: 'npm', registry: 'https://registry.example/' })
  const npmVersion = { version: '1.0.0', publishTimestamp: 1, engines: {}, ...npmRelease, permissions: { ...READ, effect: 'read' as const } }
  expect(trustOf('npm-plugin', npmVersion, keys)).toBe('verified')
  expect(trustOf('npm-plugin', { ...npmVersion, source: { type: 'npm', registry: 'https://evil.registry.example/' } }, keys)).toBe('invalid')
  expect(trustOf('npm-plugin', { ...npmVersion, source: { type: 'npm' } }, keys)).toBe('invalid')

  // A signature covering only name, version, and permissions (without source or digest) cannot raise trust.
  const barePayload = permissionsSigningPayload('bare-plugin', '1.0.0', { ...READ, effect: 'read' })
  const bareSig = { publisher: 'acme', algorithm: 'ed25519' as const, value: sign(null, Buffer.from(barePayload), privateKey).toString('base64') }
  expect(trustOf('bare-plugin', {
    version: '1.0.0', publishTimestamp: 1, source: gitSource, engines: {},
    permissions: { ...READ, effect: 'read' }, permissionsSignature: bareSig,
  }, keys)).toBe('invalid')
})

it('ranks plugins by charter terms and names the agents and terms behind each score', async () => {
  const market = await mount([
    plugin('dsh-github', { keywords: [], title: 'GitHub issues', description: 'Triage pull requests' }),
    plugin('dsh-weather', { description: 'Forecast for travel' }),
    plugin('dsh-notes', { metadata: { keywords: ['meeting', 'notes'] } }),
  ])
  const ranking = await market.rank(URL_A, [
    { agentId: 'a1', text: 'Triage every pull request and file GitHub issues.' },
    { agentId: 'a2', text: 'Write up meeting notes.' },
    { agentId: 'a3', text: 'Say hi' },
  ], 10)
  expect(ranking.map(item => item.name)).toEqual(['dsh-github', 'dsh-notes'])
  expect(ranking[0]).toMatchObject({ agentIds: ['a1'], matched: expect.arrayContaining(['github', 'issues', 'triage']) as string[] })
  expect(ranking[1]).toMatchObject({ agentIds: ['a2'], score: 4, matched: ['meeting', 'notes'] })
  expect(await market.rank(URL_A, [], 10)).toEqual([])
  expect(await market.rank(URL_A, [{ agentId: 'a1', text: 'github' }], 1)).toHaveLength(1)
})

it('counts a term once across agents and keeps index order on equal scores', () => {
  const index = { format: 1 as const, title: 't', metadata: { categories: {}, labels: {}, sortKeys: {} }, plugins: [
    { name: 'alpha', metadata: { keywords: ['shared'], labels: [], sortKeys: {} }, versions: [] },
    { name: 'beta', metadata: { keywords: ['shared'], labels: [], sortKeys: {} }, versions: [] },
  ] }
  const ranking = rankPlugins(index, [{ agentId: 'a', text: 'shared' }, { agentId: 'b', text: 'shared' }])
  expect(ranking.map(item => [item.name, item.score, item.agentIds])).toEqual([['alpha', 2, ['a', 'b']], ['beta', 2, ['a', 'b']]])
})

it('rejects a ranking limit outside 1 to 100', async () => {
  const market = await mount([])
  const error = remoteErrorOf(await market.rank(URL_A, [], 0).then(() => { throw new Error('resolved') }, (e: unknown) => e))
  expect(error?.code).toBe('plugin-market/invalid-query')
})
