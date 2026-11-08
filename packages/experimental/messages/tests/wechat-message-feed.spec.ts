/** Native article pages cross IPC with account and source checks and an opaque continuation. */
import { expect, it, vi } from 'vitest'
import { collectWechatPublisherArticles, readWechatArticlePage } from '../src/wechat-message-feed.ts'

const card = {
  id: 'a'.repeat(64),
  article: {
    publisher: 'gh_fixture', publisherName: 'Publisher', title: 'Update', digest: 'Received digest',
    url: 'https://mp.weixin.qq.com/s/Article_123', receivedAt: 1_700_000_100, publishedAt: 1_700_000_000,
  },
}

it('preserves provider metadata and leaves the card digest as a summary', () => {
  const fence = { sourceKey: 'f'.repeat(64), generation: null }
  const page = { ...fence, accountId: 'account-a', sourceId: 'source-a', items: [card], nextCursor: 'continuation' }
  expect(readWechatArticlePage(page, 'account-a', 'source-a', 1)).toEqual({
    ...fence, items: [{ publisher: 'gh_fixture', item: { id: card.id, title: 'Update', url: card.article.url,
      summary: 'Publisher\nReceived digest', publishedAt: '2023-11-14T22:13:20.000Z' } }],
    nextCursor: 'continuation',
  })
  expect(readWechatArticlePage({ available: false }, 'account-a', 'source-a', 1)).toBeNull()
  expect(() => readWechatArticlePage(page, 'account-b', 'source-a', 1)).toThrow('invalid records')
  expect(() => readWechatArticlePage(page, 'account-a', 'source-b', 1)).toThrow('invalid records')
  expect(() => readWechatArticlePage({ ...page, items: [card, card] }, 'account-a', 'source-a', 2)).toThrow('invalid records')
  const wrongOrigin = { ...card, article: { ...card.article, url: 'https://example.test/s/Article_123' } }
  expect(() => readWechatArticlePage({ ...page, items: [wrongOrigin] }, 'account-a', 'source-a', 1)).toThrow('invalid records')
})

it('selects only the exact publisher across scoped pages and discards results if authorization changes', async () => {
  const other = { ...card, id: 'b'.repeat(64), article: { ...card.article, publisher: 'gh_other' } }
  const makePage = (items: typeof card[], nextCursor: string | null) => readWechatArticlePage({
    sourceKey: 'f'.repeat(64), generation: null, accountId: 'account-a', sourceId: 'source-a', items, nextCursor,
  }, 'account-a', 'source-a', 100)
  const first = makePage([other], 'continuation')
  const second = makePage([other, card], null)
  const readPage = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  await expect(collectWechatPublisherArticles('gh_fixture', 10, readPage)).resolves.toMatchObject([{ id: card.id }])
  expect(readPage.mock.calls).toEqual([[100, undefined], [100, 'continuation']])
  const unavailable = vi.fn().mockResolvedValueOnce(makePage([card], 'continuation')).mockResolvedValueOnce(null)
  await expect(collectWechatPublisherArticles('gh_fixture', 10, unavailable)).resolves.toBeUndefined()
  await expect(collectWechatPublisherArticles('gh_fixture', 10, async () => first)).rejects.toThrow('repeated a cursor')
})

it.skipIf(process.platform === 'win32')('keeps ordinary message reads active with a native service that predates article queries', async () => {
  const { createHash } = await import('node:crypto')
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { managedProcesses } = await import('./processes.ts')
  const { NativeMessageService } = await import('../src/native-service.ts')
  const home = await mkdtemp(path.join(tmpdir(), 'canti-legacy-wechat-'))
  const executable = path.join(home, 'legacy.mjs')
  const program = `#!/usr/bin/env node
let pending = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4 && pending.length >= pending.readUInt32BE(0) + 4) {
    const end = pending.readUInt32BE(0) + 4;
    const { id, method, params } = JSON.parse(pending.subarray(4, end));
    pending = pending.subarray(end);
    let result;
    if (method === 'handshake') result = { protocol_version:1, storage:'sqlcipher', query_paging:1, epoch:'00000000-0000-4000-8000-000000000001', methods:['query','capture_apply'] };
    else if (method === 'capture_apply') result = {};
    else if (method === 'query' && params.method === 'get_messages') result = { items: [] };
    else process.exit(2);
    const reply = Buffer.from(JSON.stringify({ jsonrpc:'2.0', id, result }));
    const header = Buffer.alloc(4); header.writeUInt32BE(reply.length);
    process.stdout.write(Buffer.concat([header, reply]));
  }
});
`
  const owner = await managedProcesses()
  try {
    await writeFile(executable, program, { mode: 0o700 })
    const sha256 = createHash('sha256').update(program).digest('hex')
    const service = await NativeMessageService.start({ executable, sha256, home, accounts: ['a'],
      timeoutMs: 3000, maxInflight: 1, stopTimeoutMs: 1000 }, [], {
      processes: owner.processes, sources: [{ id: 'wechat', accountId: 'a', enabled: true, root: home,
        readerExecutable: executable, readerSha256: sha256, intervalMs: 60_000, timeoutMs: 3000,
        checkIntervalMs: 100, maxTextBytes: 4096, batchRows: 10, batchBytes: 8192 }],
    })
    try {
      const signal = new AbortController().signal
      expect(service.wechatArticleFeedAvailable).toBe(false)
      await expect(service.wechatArticleAccountKey(signal)).resolves.toBeNull()
      await expect(service.readWechatArticles(10, undefined, signal, 'old-source')).resolves.toBeNull()
      await expect(service.call({ role: 'query', method: 'get_messages', params: {} })).resolves.toEqual({ accounts: [{ items: [] }] })
    } finally { await service.close() }
  } finally {
    await owner.close()
    await rm(home, { recursive: true, force: true })
  }
})
