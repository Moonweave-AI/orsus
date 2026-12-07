/** External refresh through the real HTTP provider and a disk-backed space ledger. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import { WebRuntime } from '@moonweaveai/cantilune-web'
import * as HttpFetch from '@moonweaveai/cantilune-web-fetch-http'
import { installProxyFromEnvironment } from '@moonweaveai/cantilune-http-proxy'
import { expect, it } from 'vitest'
import { refreshExternalPage } from '../src/external.ts'

it('stores retrieved content and retains its revision after a blocked refresh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-external-'))
  const ctx = new Context()
  // The e2e runner clears ambient proxies. An explicit test route keeps the
  // real provider usable on hosts whose DNS is supplied by a proxy.
  const proxy = process.env['CANTILUNE_E2E_PROXY']
  let restoreProxy: Awaited<ReturnType<typeof installProxyFromEnvironment>> | undefined
  try {
    restoreProxy = await installProxyFromEnvironment(new Map(proxy === undefined ? [] : [['HTTPS_PROXY', { value: proxy }]]), (message) => { throw new Error(message) })
    await ctx.plugin(Storage)
    await ctx.plugin(Sqlite, { path: join(root, 'spaces.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(WebRuntime, {})
    await ctx.plugin(HttpFetch, { maxResponseBytes: 100_000, maxBodyChars: 100_000, timeoutMs: 30_000, maxRedirects: 2, userAgent: 'cantilune-workspace-test' })
    const space = await ctx.spaceRegistry.createSpace('External references', null)
    const source = await ctx.spaceRegistry.createPage({
      spaceId: space.id, title: 'Example', kind: 'content', bodyKind: 'external', mediaType: 'text/html',
      externalUri: 'https://example.com/', text: 'Unrefreshed link',
    })
    const revisionId = await refreshExternalPage(ctx.spaceRegistry, ctx.web, source.page.id, source.revision.id, 'owner', AbortSignal.timeout(30_000))
    const revision = ctx.spaceRegistry.listRevisions(source.page.id).find(item => item.id === revisionId)
    expect(revision?.text).toContain('Example Domain')
    expect(revision?.origin).toBe('sync')
    expect(revision?.syncCursor).toBe(revision?.digest)
    expect(ctx.spaceRegistry.listRevisions(source.page.id)[0]?.text).toBe('Unrefreshed link')

    const blocked = await ctx.spaceRegistry.createPage({
      spaceId: space.id, title: 'Private address', kind: 'content', bodyKind: 'external', mediaType: 'text/plain',
      externalUri: 'http://127.0.0.1/', text: 'Retain this content',
    })
    await expect(refreshExternalPage(ctx.spaceRegistry, ctx.web, blocked.page.id, blocked.revision.id, 'owner', AbortSignal.timeout(30_000))).rejects.toThrow()
    expect(ctx.spaceRegistry.getPage(blocked.page.id)?.headRevisionId).toBe(blocked.revision.id)
    expect(ctx.spaceRegistry.listRevisions(blocked.page.id)).toHaveLength(1)
    expect(ctx.spaceRegistry.listRevisions(blocked.page.id)[0]?.text).toBe('Retain this content')
  } finally {
    try {
      await ctx.fiber.dispose()
    } finally {
      try {
        await restoreProxy?.()
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  }
})
