/** Isolated, synthetic catalog used by component tests and browser visual checks. */
import { useState } from 'react'
import type { FeedSource, FeedSourceId } from '@moonweaveai/cantilune-feed-collector/types'
import type { DesktopFeedBridge } from '@moonweaveai/cantilune-feed-collector/desktop-types'
import { FeedPage } from '../../src/client/FeedPage.tsx'
import { en, zh } from '../../src/client/locales.ts'

const source = (id: string, name: string, category: string, available: FeedSource['available'] = []): FeedSource => ({
  id: id as FeedSourceId, name, category, flows: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'], available,
})
/** Fictional registrations with existing platform names; no real account, service or content is accessed. */
export const catalogFixture: FeedSource[] = [
  source('fixture-bilibili', 'Bilibili', '02 视频与直播', ['F4']),
  source('fixture-xhs', '小红书', '01 社交与社区'), source('fixture-zhihu', '知乎', '01 社交与社区', ['F4']),
  { ...source('fixture-github', 'GitHub', '06 开发者与开源', ['F4']), issuer: 'github', accountFlows: ['F2'] },
  source('fixture-wechat', '微信公众号文章', '05 新闻与阅读', ['F5']), source('fixture-x', 'X Twitter', '01 社交与社区'),
  source('fixture-youtube', 'YouTube', '02 视频与直播', ['F4']), source('fixture-notion', 'Notion', '08 办公与知识'),
  source('fixture-jike', '即刻', '01 社交与社区'), source('feed-d077d0b18e19cd2e', '抖音', '02 视频与直播'),
]
const empty = async () => ({ status: 'ok' as const, items: [], fetchedAt: '2026-11-07T00:00:00Z' })
const metadata = async () => [{ id: 'fixture-bilibili' as FeedSourceId, flows: ['F2', 'F4', 'F6'] as const,
  loginFlows: ['F2', 'F6'] as const, publicFlows: ['F4'] as const, autoFlows: ['F2'] as const, canConnect: true }]

/**
 * Render the actual FeedPage with bounded synthetic services for light/dark browser checks.
 * @param props - UI locale, English by default.
 * @returns The interactive source catalog and source details without external requests.
 */
export function FeedCatalogFixture({ chinese = false, expired = false }: { chinese?: boolean; expired?: boolean }) {
  const [saved, setSaved] = useState(false)
  const desktop: DesktopFeedBridge = {
    catalog: metadata, connection: async () => saved ? 'saved-session' : 'signed-out',
    open: async () => { setSaved(true) }, disconnect: async () => { setSaved(false) },
    read: async () => expired ? { status: 'auth-required' } : empty(),
  }
  const copy: Readonly<Record<string, string>> = chinese ? zh : en
  return <FeedPage t={key => copy[key] ?? key} catalog={async () => catalogFixture} read={empty} readInput={empty}
    desktop={desktop} mastodonConnection={async () => null} beginMastodon={async () => null}
    finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })}
    disconnectMastodon={async () => true} issuerConnections={async () => [{ provider: 'github', account: 'synthetic-owner' }]}
    upsertSubscription={async () => {}} removeSubscription={async () => true} />
}
