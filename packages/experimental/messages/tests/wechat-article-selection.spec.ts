/** An explicit Host source selection scopes article reads while preserving every other capture configuration. */
import { afterEach, expect, it, vi } from 'vitest'
import { Config as configSchema, openService, type Config } from '../src/index.ts'
import type { WeChatSourceConfig } from '../src/capture-types.ts'
import { MessageRuntime } from '../src/runtime.ts'

const transport = vi.hoisted(() => ({ start: vi.fn(), control: vi.fn(), query: vi.fn(), close: vi.fn() }))
vi.mock('../src/rust-client.ts', () => ({ RustClient: class {
  static async start() { transport.start(); return new this() }
  get wechatArticles() { return true }
  get wechatArticlePublisher() { return true }
  async control(method: string, params: Readonly<Record<string, unknown>>): Promise<void> { await transport.control(method, params) }
  async query(method: string, params: Readonly<Record<string, unknown>>) {
    transport.query(method, params)
    const fence = { sourceKey: 'f'.repeat(64), generation: null }
    if (params.method === 'get_wechat_article_scope') return fence
    if (params.method !== 'get_wechat_articles') throw new Error('Unexpected synthetic query')
    return { ...fence, accountId: params.account, sourceId: params.sourceId, nextCursor: null,
      items: [{ id: 'e'.repeat(64), article: { publisher: 'gh_fixture', publisherName: 'Publisher', title: params.account,
        url: 'https://mp.weixin.qq.com/s/Article_123', digest: null, receivedAt: 1700000100, publishedAt: null } }] }
  }
  async close() { transport.close() }
} }))

const processes = { spawn: vi.fn(() => { throw new Error('Native launch is forbidden in this test') }) }
function source(id: string, accountId: string, enabled = true): WeChatSourceConfig {
  return { id, accountId, enabled, root: `/synthetic/${accountId}/db_storage`,
    readerExecutable: '/synthetic/reader', readerSha256: 'b'.repeat(64), intervalMs: 5000, timeoutMs: 1000,
    checkIntervalMs: 100, maxTextBytes: 1000, batchRows: 10, batchBytes: 2000 }
}
function config(): Config {
  return { runtimeEnabled: true, home: '/synthetic/messages', accountIds: ['account-a', 'account-b'], conversationIds: [],
    native: { executable: '/synthetic/service', sha256: 'a'.repeat(64), timeoutMs: 1000, maxInflight: 2, stopTimeoutMs: 100 },
    wechatSources: [source('source-a', 'account-a'), source('source-b', 'account-b')] }
}
afterEach(() => { vi.resetAllMocks() })

it('routes the explicit selected source through the runtime and fences retained reads after selection changes', async () => {
  const spec = config()
  spec.wechatArticleSourceId = 'source-b'
  const runtime = new MessageRuntime(() => spec, openService, processes)
  const signal = new AbortController().signal
  try {
    await runtime.prepare()
    expect(runtime.wechatArticleFeedAvailable()).toBe(true)
    expect(transport.control.mock.calls[0]?.[0]).toBe('capture_apply')
    expect(transport.control.mock.calls[0]?.[1]).toMatchObject({ sources: [
      { enabled: true, source: { id: 'source-a' } }, { enabled: true, source: { id: 'source-b' } },
    ] })
    const key = await runtime.wechatArticleAccountKey(signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect((await runtime.readWechatArticles(10, undefined, signal, key!))?.items[0]?.item.title).toBe('account-b')
    expect(transport.query).toHaveBeenCalledWith('query', expect.objectContaining({
      method: 'get_wechat_articles', account: 'account-b', sourceId: 'source-b',
    }))
    spec.wechatArticleSourceId = 'source-a'
    await runtime.refresh()
    expect(await runtime.wechatArticleAccountKey(signal)).not.toBe(key)
    await expect(runtime.readWechatArticles(10, undefined, signal, key!)).resolves.toBeNull()
    expect(spec.wechatSources?.every(row => row.enabled)).toBe(true)
    expect(processes.spawn).not.toHaveBeenCalled()
  } finally { await runtime.close() }
})

it('keeps exactly-one eligible source behavior when no selector is configured', async () => {
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  const signal = new AbortController().signal
  try {
    await runtime.prepare()
    expect(runtime.wechatArticleFeedAvailable()).toBe(false)
    await expect(runtime.wechatArticleAccountKey(signal)).resolves.toBeNull()
    expect(transport.query).not.toHaveBeenCalled()
    spec.wechatSources = [source('source-a', 'account-a')]
    await runtime.refresh()
    expect(runtime.wechatArticleFeedAvailable()).toBe(true)
    await expect(runtime.wechatArticleAccountKey(signal)).resolves.toMatch(/^[a-f0-9]{64}$/)
  } finally { await runtime.close() }
})

it('keeps a paused selection unavailable without falling back to another enabled account', async () => {
  const spec = config()
  spec.wechatArticleSourceId = 'source-a'
  spec.wechatSources = [source('source-a', 'account-a', false), source('source-b', 'account-b')]
  const runtime = new MessageRuntime(() => spec, openService, processes)
  try {
    await runtime.prepare()
    expect(runtime.wechatArticleFeedAvailable()).toBe(false)
    await expect(runtime.wechatArticleAccountKey(new AbortController().signal)).resolves.toBeNull()
    expect(transport.query).not.toHaveBeenCalled()
    expect(spec.wechatSources?.[1]?.enabled).toBe(true)
  } finally { await runtime.close() }
})

it.each(['missing', 'unauthorized', 'duplicate'] as const)('rejects a %s selected source before native startup', async (kind) => {
  const spec = config()
  spec.wechatArticleSourceId = kind === 'missing' ? 'missing' : 'source-a'
  if (kind === 'unauthorized') spec.accountIds = ['account-b']
  if (kind === 'duplicate') spec.wechatSources = [source('source-a', 'account-a'), source('source-a', 'account-b')]
  const runtime = new MessageRuntime(() => spec, openService, processes)
  try {
    await expect(runtime.prepare()).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(transport.start).not.toHaveBeenCalled()
    expect(transport.control).not.toHaveBeenCalled()
  } finally { await runtime.close() }
})

it('accepts only a stable configured source identifier in the selector schema', () => {
  for (const id of ['', '/synthetic/source', 'x'.repeat(129)]) {
    expect(() => configSchema({ home: ':memory:', wechatArticleSourceId: id })).toThrow()
  }
  expect(configSchema({ home: ':memory:', wechatArticleSourceId: 'source-a' }).get().wechatArticleSourceId).toBe('source-a')
})
