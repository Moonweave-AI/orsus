/** Check the built Desktop Host feed client and the shell IPC dispatcher together. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brandString } from '@moonweaveai/cantilune-brand'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'
import type { FeedSourceId } from '@moonweaveai/cantilune-feed-collector/types'
import { expect, it } from 'vitest'
import { DesktopHostProcess } from '../src/host-process.ts'

const require = createRequire(import.meta.url)
const hostFeed = new URL('../../desktop-host/lib/types/feeds.js', import.meta.url)
const cordis = pathToFileURL(require.resolve('@moonweaveai/cordis'))

it('carries selected instances and private account scopes through the built Host client', { retry: 0 }, async () => {
  const selected = feedCatalog.find(source => source.name === 'Discourse论坛通用')
  if (selected === undefined) throw new Error('Missing Discourse catalog source')
  const source = brandString<FeedSourceId>(selected.id)
  const instances = ['https://alpha.example', 'https://beta.example']
  const root = await mkdtemp(join(tmpdir(), 'dsh-built-feed-host-'))
  let host: DesktopHostProcess | undefined
  try {
    const directory = join(root, 'node_modules', '@moonweaveai', 'cantilune-desktop-host')
    await mkdir(join(directory, 'lib'), { recursive: true })
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    // The fixture loads the emitted Host plugin and sends readiness only after all real IPC replies settle.
    await writeFile(join(directory, 'lib', 'index.js'), `
      import assert from 'node:assert/strict'
      import { Context } from ${JSON.stringify(cordis.href)}
      import * as feeds from ${JSON.stringify(hostFeed.href)}
      const ctx = new Context()
      process.on('message', (message) => {
        if (message.type !== 'shutdown') return
        void ctx.fiber.dispose().then(() => process.send({ type: 'shutdown-complete' }, () => process.disconnect()))
      })
      await ctx.plugin(feeds)
      const provider = ctx.desktopFeedProvider
      const [source] = provider.catalog()
      assert.deepEqual(source.instanceFlows, ['F2'])
      assert.deepEqual(source.inputFlows, { F2: 'site' })
      assert.deepEqual(source.loginFlows, ['F2'])
      const instances = ${JSON.stringify(instances)}
      const results = await Promise.all(instances.map(async instance => {
        const account = await provider.accountKey(source.id, 'F2', undefined, undefined, instance)
        assert.match(account, /^[0-9a-f]{64}$/u)
        return { account, feed: await provider.read(source.id, 'F2', instance, undefined, account) }
      }))
      assert.deepEqual(results.map(row => row.account), ['a'.repeat(64), 'b'.repeat(64)])
      assert.deepEqual(results.map(row => row.feed.items[0].title), instances)
      assert.equal((await provider.read(source.id, 'F2', instances[0], undefined, results[1].account)).status, 'auth-required')
      assert.equal((await provider.read(source.id, 'F2', instances[0], undefined, 'malformed')).status, 'unavailable')
      assert.equal((await provider.search(source.id, 'fixture query', undefined, results[0].account)).items[0].id, 'search')
      assert.equal((await provider.readItem(source.id, 'F2', { id: '7' }, undefined, results[0].account)).items[0].id, '7')
      assert.equal(await provider.accountKey(source.id, 'F2'), null)
      process.send({ type: 'ready', url: 'http://127.0.0.1/', feedChannel: true })
    `)
    host = new DesktopHostProcess(process.execPath, root, root, undefined, process.env, undefined, undefined, undefined, undefined, {
      catalog: () => [{ id: source, flows: ['F2'], instanceFlows: ['F2'], inputFlows: { F2: 'site' }, loginFlows: ['F2'] }],
      async accountKey(id, flow, _signal, scope, resource) {
        expect([id, flow, scope]).toEqual([source, 'F2', undefined])
        if (resource === instances[0]) return 'a'.repeat(64)
        if (resource === instances[1]) return 'b'.repeat(64)
        return null
      },
      async read(id, flow, input, _signal, expectedAccountKey) {
        expect([id, flow]).toEqual([source, 'F2'])
        if (input === undefined || !instances.includes(input)) return { status: 'unavailable' }
        expect(['a'.repeat(64), 'b'.repeat(64)]).toContain(expectedAccountKey)
        if (expectedAccountKey !== (input === instances[0] ? 'a'.repeat(64) : 'b'.repeat(64))) return { status: 'auth-required' }
        return { status: 'ok', fetchedAt: '2026-11-05T00:00:00Z', items: [{ id: '7', title: input }] }
      },
      async search(id, query, _signal, expectedAccountKey) {
        expect([id, query, expectedAccountKey]).toEqual([source, 'fixture query', 'a'.repeat(64)])
        return { status: 'ok', fetchedAt: '2026-11-05T00:00:00Z', items: [{ id: 'search', title: 'Search result' }] }
      },
      async detail(id, flow, item, _signal, expectedAccountKey) {
        expect([id, flow, item, expectedAccountKey]).toEqual([source, 'F2', { id: '7' }, 'a'.repeat(64)])
        return { status: 'ok', fetchedAt: '2026-11-05T00:00:00Z', items: [{ id: '7', title: 'Retained item' }] }
      },
    })
    await expect(host.start()).resolves.toMatchObject({ url: 'http://127.0.0.1/' })
    await host.stop(true)
  } finally {
    await host?.stop()
    await rm(root, { recursive: true, force: true })
  }
})
