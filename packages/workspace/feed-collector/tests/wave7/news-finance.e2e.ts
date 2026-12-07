/** Live anonymous native feeds retain their item identity through collected search and full-text reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it } from 'vitest'
import FeedController from '../../src/index.ts'

const cases = [
  { name: '同花顺', flow: 'F1' },
  { name: '老虎社区', flow: 'F1' },
  { name: '机器之心', flow: 'F4', resource: 'https://www.jiqizhixin.com/awards/2021/events' },
] as const

it.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1').each(cases)('reads live $name $flow and opens the same retained native item', async (test) => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    const invocation: RemoteInvocation = { peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 20_000 }))
    const source = feeds.catalog().find(source => source.name === test.name)
    if (!source) throw new Error('Missing registered news-finance source')
    const result = 'resource' in test ? await feeds.readInput(source.id, test.flow, test.resource) : await feeds.read(source.id, test.flow)
    if (result.status !== 'ok') throw new Error(`Live ${test.name} collection: ${result.status}`)
    const item = result.items[0]
    if (!item?.ref) throw new Error(`Live ${test.name} collection has no item reference`)
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: test.flow, query: item.title })
    if (search.status !== 'ok') throw new Error(`Live ${test.name} retained search: ${search.status}`)
    expect(search.items.some(hit => hit.ref === item.ref && hit.item.id === item.id)).toBe(true)
    const opened = await feeds.readItem(item.ref)
    if (opened.status !== 'ok') throw new Error(`Live ${test.name} item: ${opened.status}`)
    expect(opened.hit.item.id).toBe(item.id)
    expect(opened.hit.item.url).toBe(item.url)
    if (opened.content.kind !== 'full') throw new Error(`Live ${test.name} item has no full content`)
    expect(opened.content.text.length).toBeGreaterThan(0)
    console.info(JSON.stringify({ source: test.name, flow: test.flow, items: result.items.length,
      selectedId: item.id, fullBodyChars: opened.content.text.length }))
    if (test.name === '机器之心') {
      expect(result.items).toHaveLength(10)
      expect(item.summary).toContain('2021 · 年度开源事件 TOP 10')
    }
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
  }
}, 45_000)
