/** Audit tests verifying 100% search coverage across all 485 feedCatalog entries and anti-noise search gates. */
import { brandString } from '@moonweaveai/cantilune-brand'
import { describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import {
  auditCatalogSearchCoverage, resolveCatalogSearchSpec, resolveCatalogSearchSpecByName,
} from '../src/catalog-search-registry.ts'
import {
  isBlockedSearchResult, matchesQueryRelevance, resolveSourceDomain, searchSourceLive,
} from '../src/source-live-search.ts'
import type { FeedSourceId } from '../src/types.ts'

describe('485-source catalog search coverage audit', () => {
  it('assigns an explicit strategy and valid canonical domains across all 485 feedCatalog entries with zero gaps', () => {
    expect(feedCatalog).toHaveLength(485)
    const audit = auditCatalogSearchCoverage(feedCatalog)
    expect(audit.total).toBe(485)
    expect(audit.unmapped).toEqual([])
    expect(audit.invalidDomains).toEqual([])

    const strategySum = Object.values(audit.byStrategy).reduce((sum, count) => sum + count, 0)
    expect(strategySum).toBe(485)
    expect(audit.byStrategy['direct-api']).toBeGreaterThanOrEqual(30)
    expect(audit.byStrategy['scoped-site']).toBeGreaterThanOrEqual(200)
    expect(audit.byStrategy['private-account']).toBeGreaterThanOrEqual(25)
    expect(audit.byStrategy['instance-url']).toBeGreaterThanOrEqual(15)

    for (const entry of feedCatalog) {
      const spec = resolveCatalogSearchSpec(entry)
      if (spec.strategy === 'scoped-site') {
        expect(spec.domains.length, `${entry.name} must define at least one canonical domain`).toBeGreaterThan(0)
      }
      if (spec.strategy === 'private-account' || spec.strategy === 'instance-url') {
        expect(spec.domains, `${entry.name} must not map to public domains`).toEqual([])
        expect(resolveSourceDomain(entry.name)).toBeUndefined()
      }
    }
  })

  it('guards private-account and unconfigured instance-url sources without making any network requests', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const signal = new AbortController().signal

    for (const name of ['Gmail', 'Outlook.com', 'QQ邮箱', 'Flomo', 'RSS / Atom 任意网站', 'ActivityPub实例', 'WordPress自托管站点']) {
      const entry = feedCatalog.find(item => item.name === name)
      expect(entry, `catalog should contain ${name}`).toBeDefined()
      const res = await searchSourceLive({
        sourceId: brandString<FeedSourceId>(entry!.id),
        sourceName: entry!.name,
        query: 'AI Agent',
        limit: 5,
        signal,
        timeoutMs: 2000,
        fetchImpl: fetchMock,
      })
      expect(res).toEqual({ record: null, partial: false })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects anti-bot, login, recruitment subdomain, bare homepage, and index pages across high-precision platforms', () => {
    const xhsSpec = resolveCatalogSearchSpecByName('小红书')
    expect(isBlockedSearchResult({
      title: '小红书校园招聘 - 算法工程师',
      url: 'https://job.xiaohongshu.com/position/12345',
    }, xhsSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '小红书发现页',
      url: 'https://www.xiaohongshu.com/explore',
    }, xhsSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '小红书高效率笔记方法分享',
      url: 'https://www.xiaohongshu.com/discovery/item/66aabbcc1122',
    }, xhsSpec)).toBe(false)

    const wechatSpec = resolveCatalogSearchSpecByName('微信公众号文章')
    expect(isBlockedSearchSpecAccepted(wechatSpec, '微信公众平台', 'https://mp.weixin.qq.com/')).toBe(false)
    expect(isBlockedSearchSpecAccepted(wechatSpec, '当前环境异常，请完成验证后继续访问', 'https://mp.weixin.qq.com/s/blocked123')).toBe(false)
    expect(isBlockedSearchSpecAccepted(wechatSpec, '公众号后台登录', 'https://mp.weixin.qq.com/cgi-bin/loginpage')).toBe(false)
    expect(isBlockedSearchSpecAccepted(wechatSpec, '开源多智能体架构实战', 'https://mp.weixin.qq.com/s/RealArticleId99')).toBe(true)

    const kuaishouSpec = resolveCatalogSearchSpecByName('快手')
    expect(isBlockedSearchResult({
      title: '游戏直播分类 - 快手直播',
      url: 'https://live.kuaishou.com/cate/DQRM/',
    }, kuaishouSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '快手搜索结果页',
      url: 'https://live.kuaishou.com/search/AI',
    }, kuaishouSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '快手社会招聘',
      url: 'https://zhaopin.kuaishou.com/recruit/e/',
    }, kuaishouSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '快手科技评测短视频',
      url: 'https://www.kuaishou.com/short-video/3xabc12345',
    }, kuaishouSpec)).toBe(false)

    const douyinSpec = resolveCatalogSearchSpecByName('抖音')
    expect(isBlockedSearchResult({
      title: '抖音发现页',
      url: 'https://www.douyin.com/discover',
    }, douyinSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: '字节跳动招聘',
      url: 'https://jobs.douyin.com/position/99',
    }, douyinSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: 'Just a moment...',
      url: 'https://www.douyin.com/video/7400123456',
    }, douyinSpec)).toBe(true)
    expect(isBlockedSearchResult({
      title: 'AI 视频剪辑技巧详解',
      url: 'https://www.douyin.com/video/7400123456',
    }, douyinSpec)).toBe(false)
  })

  it('enforces query relevance using Latin tokens and CJK bigrams while rejecting unrelated hot-list items', () => {
    expect(matchesQueryRelevance('大模型推理优化', {
      title: '大模型推理引擎与 KV Cache 优化实践',
      url: 'https://zhuanlan.zhihu.com/p/1001',
    })).toBe(true)

    expect(matchesQueryRelevance('大模型推理优化', {
      title: '今日娱乐热搜榜：明星红毯造型盘点',
      summary: '最新热门话题合集',
      url: 'https://www.zhihu.com/hot',
    })).toBe(false)

    expect(matchesQueryRelevance('TypeScript Agent Architecture', {
      title: 'Building a TypeScript Agent Runtime',
      url: 'https://dev.to/author/typescript-agent',
    })).toBe(true)

    expect(matchesQueryRelevance('TypeScript Agent Architecture', {
      title: 'Top 10 Summer Pasta Recipes',
      url: 'https://dev.to/author/pasta',
    })).toBe(false)

    expect(matchesQueryRelevance('猫', {
      title: '如何科学养猫：新手指南',
      url: 'https://www.zhihu.com/question/555',
    })).toBe(true)

    expect(matchesQueryRelevance('猫', {
      title: '分布式数据库一致性算法',
      url: 'https://www.zhihu.com/question/556',
    })).toBe(false)
  })
})

function isBlockedSearchSpecAccepted(
  spec: ReturnType<typeof resolveCatalogSearchSpecByName>,
  title: string,
  url: string,
): boolean {
  return !isBlockedSearchResult({ title, url }, spec)
}
