/** Public topic identity and membership checks for Maimai social feeds. */
import { expect, it } from 'vitest'
import { maimaiSocialDetails, maimaiSocialInputs, maimaiSocialRoutes } from '../src/routes/maimai-social.ts'

const topic = 'vbMo8mr1'
const target = `https://maimai.cn/n/content/global-topic?topic_id=${topic}`
const key = '6055c35e8cdb47c0a6c294acb18616f9'
const topicTag = [{ id: topic }]
const gossip = { id: '36330936', egid: key, title: 'Public topic post', copy_text: 'Visible topic body', global_topics: topicTag }
const post = { id: '1895627826', efid: 'vskDDAQ658sthDj_lsdvRw', style1: {
  copy_text: 'Visible regular post', text: `<dref v=${encodeURIComponent(`taoumaimai://rct?component=GossipGlobalTopicList&topic_id=${topic}&circle_type=9`)}>Topic</dref>`,
} }

function page(feeds: unknown[], headerId = topic, feedCount = feeds.length) {
  return '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({
    page: '/global-topic', query: { topic_id: topic },
    props: { pageProps: { topicHeader: { id: headerId, topic_name: 'Fixture topic', feed_count: feedCount },
      topicFeeds: feeds, pageError: null } },
  }) + '</script>'
}

it('keeps exact posts from the selected public topic and omits unrelated recommendations', async () => {
  const adapter = maimaiSocialInputs[0]![1]
  const url = adapter.resolve(target + '&share_channel=5', 'F3')!
  expect(adapter.resolve(topic, 'F3')?.href).toBe(target)
  expect(url.href).toBe(target)
  expect(adapter.resolve('https://outside.invalid/n/content/global-topic?topic_id=' + topic, 'F3')).toBeUndefined()
  expect(adapter.resolve(target + '&topic_id=another1', 'F3')).toBeUndefined()
  const foreign = { ...gossip, id: '36330937', global_topics: [{ id: 'another1' }] }
  await expect(adapter.readFixed!(url, async () => new Response(page([foreign, gossip, post])))).resolves.toMatchObject([
    { id: 'gossip:36330936', url: `https://maimai.cn/community/gossip-detail/36330936?egid=${key}&gid=36330936`,
      content: { text: 'Visible topic body', truncated: true } },
    { id: post.id, url: `https://maimai.cn/article/detail?efid=${post.efid}&fid=${post.id}` },
  ])
  await expect(adapter.readFixed!(url, async () => new Response(page([gossip], 'another1')))).rejects.toThrow('Invalid Maimai public topic')
  await expect(adapter.readFixed!(url, async () => new Response(page([foreign])))).rejects.toThrow('no identifiable posts')
  await expect(adapter.readFixed!(url, async () => new Response(page([])))).resolves.toEqual([])
})

it('opens only the selected creator’s own public posts', async () => {
  const adapter = maimaiSocialInputs.find(([name, input]) => name === '脉脉职场动态' && input.flows.includes('F5'))![1]
  const guid = 'DUEaG5jfJQo'
  const url = adapter.resolve(guid, 'F5')!
  const label = 'Fixture creator'
  const avatar = 'https://i9.taou.com/maimai/p/40027/fixture-a160'
  const row = { ...gossip, id: Number(gossip.id), author_info: { name: label, avatar } }
  const document = (gossips: unknown[], profileGuid = guid) => '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({
    page: '/gossip-profile/[guid]', query: { guid },
    props: { pageProps: { pageStatus: 'success', shareData: { link: url.href },
      profileHeader: { result: 'ok', guid: profileGuid, community_info_status: {
        nickname_status: { nickname: label }, avatar_status: { avatar_url: avatar },
      },
      author_stats: { gossip: gossips.length } }, gossips } },
  }) + '</script>'
  expect(url.href).toBe('https://maimai.cn/n/content/gossip-profile/DUEaG5jfJQo')
  expect(adapter.resolve('https://outside.invalid/n/content/gossip-profile/DUEaG5jfJQo', 'F5')).toBeUndefined()
  await expect(adapter.readFixed!(url, async () => new Response(document([row])))).resolves.toMatchObject([
    { id: 'gossip:36330936', summary: label },
  ])
  await expect(adapter.readFixed!(url, async () => new Response(document([row], 'OtherAuthor')))).rejects.toThrow('Invalid Maimai creator page')
  await expect(adapter.readFixed!(url, async () => new Response(document([
    { ...row, author_info: { name: label, avatar: 'https://i9.taou.com/maimai/p/40027/other-a160' } },
  ]))))
    .rejects.toThrow('another creator')
})

it('preserves the chart rank and reads metadata for the matching public topic', () => {
  const route = maimaiSocialRoutes[0]!
  const detail = maimaiSocialDetails[0]!
  const ranked = (id: string, count: number) => ({ id, name: id, view_count: count,
    schema: `taoumaimai://rct?component=GossipGlobalTopicList&topic_id=${id}&circle_type=9` })
  const chart = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({
    page: '/hot-rank/topic', props: { pageProps: { pageStatus: 'success', pageTitle: '脉脉热榜',
      topics: [ranked(topic, 100), ranked('OtherTopic', 200)] } },
  }) + '</script>'
  const items = route.parse!(chart)
  expect(items).toMatchObject([{ id: `topic:${topic}`, summary: '#1' }, { id: 'topic:OtherTopic', summary: '#2' }])
  expect(() => route.parse!(chart.replace(`topic_id=${topic}`, 'topic_id=OtherTopic'))).toThrow('Invalid Maimai ranked topic')
  expect(detail.resolve(items[0]!, 'F4')?.href).toBe(target)
  expect(detail.parse(page([gossip]), items[0]!)).toEqual({ format: 'text', text: 'Fixture topic\n1 条帖子' })
  expect(detail.parse(page([gossip], 'OtherTopic'), items[0]!)).toBeUndefined()
})
