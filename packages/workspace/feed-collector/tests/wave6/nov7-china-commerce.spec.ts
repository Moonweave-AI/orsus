/** Identity and failure cases for the public Dewu share document reader. */
import { expect, it } from 'vitest'
import { nov7ChinaCommerceDetailRoutes } from '../../src/platform-batches/wave6/nov7-china-commerce.ts'

const route = nov7ChinaCommerceDetailRoutes[0]!
const item = { id: '155551404', title: 'A retained image post', url: 'https://m.dewu.com/rn-activity/community-share?trendId=155551404' }
const image = { mediaType: 'img', url: 'https://image-cdn.poizon.com/app/photo.webp' }

function document(options: {
  id?: string
  query?: string
  propsId?: string
  code?: number
  type?: number
  text?: string
  media?: unknown[]
  duplicate?: boolean
} = {}): string {
  const content = { contentId: options.id ?? item.id, contentType: options.type ?? 0,
    content: options.text ?? 'Full post caption\nSecond paragraph', media: { list: options.media ?? [image] } }
  const row = { content }
  const state = { page: '/community/community-share', query: { trendId: options.query ?? item.id },
    props: { pageProps: { trendId: options.propsId ?? item.id, metaOGInfo: { code: options.code ?? 200,
      data: options.duplicate ? [row, row] : [row] } } } }
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(state).replaceAll('<', '\\u003c')}</script>`
}

it('resolves only the retained native share identity and removes tracking parameters', () => {
  expect(route.resolve({ ...item, url: `${item.url}&shareToken=tracking` }, 'F4')?.href).toBe(item.url)
  for (const url of ['https://evil.example/rn-activity/community-share?trendId=155551404',
    `${item.url}&trendId=42`, item.url.replace('155551404', '42'), item.url.replace('/rn-activity/', '/other/'),
    item.url.replace('https:', 'http:'), item.url.replace('m.dewu.com', 'user@m.dewu.com')]) {
    expect(route.resolve({ ...item, url }, 'F4')).toBeUndefined()
  }
  expect(route.resolve({ ...item, id: '0' }, 'F3')).toBeUndefined()
})

it('returns full caption and all original images without executing caption markup', () => {
  expect(route.parse(document({ text: '<script>caption text</script>', media: [image, image,
    { ...image, url: 'https://image-cdn.poizon.com/app/second.webp' }] }), item)).toEqual({
    text: '<script>caption text</script>\n\nhttps://image-cdn.poizon.com/app/photo.webp\n\nhttps://image-cdn.poizon.com/app/second.webp', format: 'text',
  })
  expect(route.parse(document({ text: '', media: [image] }), item)?.text).toBe(image.url)
})

it('rejects foreign, ambiguous, deleted, video and unreadable shares', () => {
  for (const body of [document({ id: '42' }), document({ query: '42' }), document({ propsId: '42' }),
    document({ duplicate: true }), document({ code: 404 }), document({ type: 1 }), document({ text: '', media: [] }),
    document({ media: [{ ...image, url: 'javascript:alert(1)' }] }), document({ media: [{ ...image, mediaType: 'video' }] }),
    '<html>Login required</html>', '<script id="__NEXT_DATA__">invalid</script>',
    document().replace('/community/community-share', '/login')]) {
    expect(route.parse(body, item)).toBeUndefined()
  }
  expect(route.parse(document(), { ...item, url: item.url.replace('155551404', '42') })).toBeUndefined()
})
