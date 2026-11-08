import { describe, expect, it } from 'vitest'
import { getInputAdapter } from '../src/input-routes.ts'
import { isLegacyFeedFlowExcluded } from '../src/legacy-flow-exclusions.ts'
import { routes } from '../src/routes.ts'

describe('legacy flow exclusions', () => {
  it('excludes the incompatible legacy registry and leaves other readers eligible', () => {
    expect(isLegacyFeedFlowExcluded('host-fixed', 'CSDN博客', 'F3')).toBe(true)
    expect(isLegacyFeedFlowExcluded('host-resource', 'CSDN博客', 'F3')).toBe(false)
    expect(isLegacyFeedFlowExcluded('desktop', 'CSDN博客', 'F3')).toBe(false)

    expect(isLegacyFeedFlowExcluded('host-resource', 'ActivityPub实例', 'F2')).toBe(true)
    expect(isLegacyFeedFlowExcluded('host-resource', 'ActivityPub实例', 'F5')).toBe(false)
    expect(isLegacyFeedFlowExcluded('desktop', 'ActivityPub实例', 'F2')).toBe(false)

    expect(isLegacyFeedFlowExcluded('desktop', '淘宝', 'F6')).toBe(true)
    expect(isLegacyFeedFlowExcluded('desktop', '淘宝', 'F4')).toBe(true)
    expect(isLegacyFeedFlowExcluded('desktop', '淘宝', 'F1')).toBe(false)
  })

  it('keeps public platform recommendations and unrelated source flows', () => {
    expect(isLegacyFeedFlowExcluded('host-fixed', 'Lemon8', 'F1')).toBe(false)
    expect(isLegacyFeedFlowExcluded('host-fixed', 'Steam', 'F4')).toBe(false)
    expect(isLegacyFeedFlowExcluded('desktop', 'Reddit', 'F3')).toBe(false)
    expect(isLegacyFeedFlowExcluded('desktop', 'Reddit', 'F6')).toBe(false)
  })

  it('loads the selected publisher reader without the old homepage defaults', () => {
    expect(routes.some(route => route.sourceName === '格隆汇' && route.flow === 'F5')).toBe(false)
    expect(getInputAdapter('格隆汇', 'F5')).toMatchObject({ input: 'account' })
    expect(routes.some(route => route.sourceName === 'Steam' && route.flow === 'F4')).toBe(true)
  })

  it('leaves demonstration and corporate announcement datasets out of consumer feeds', () => {
    expect(routes.some(route => route.sourceName === 'Shopify商店生态' && route.url.includes('mock.shop'))).toBe(false)
    expect(routes.some(route => route.sourceName === 'OKX Feed' && route.url.includes('/support/announcements'))).toBe(false)
  })

  it('removes obsolete anonymous routes without excluding their replacement readers', () => {
    const selections = [
      ['AliExpress', 'F4'], ['Investing.com', 'F4'], ['Investing.com', 'F5'],
      ['英为财情Investing.com', 'F4'], ['英为财情Investing.com', 'F5'],
      ['Stocktwits', 'F1'], ['Stocktwits', 'F4'],
      ['Discourse站点集群', 'F2'],
    ] as const
    for (const [source, flow] of selections) {
      expect(routes.some(route => route.sourceName === source && route.flow === flow)).toBe(false)
      expect(isLegacyFeedFlowExcluded('desktop', source, flow)).toBe(false)
    }
    expect(getInputAdapter('Stocktwits', 'F5')).toBeDefined()
  })

  it('lets the signed-in author reader replace the unavailable public route', () => {
    expect(getInputAdapter('雪球', 'F5')).toBeUndefined()
    expect(isLegacyFeedFlowExcluded('desktop', '雪球', 'F5')).toBe(false)
  })
})
