/** Public LOFTER recommendations and post detail. */
import { describe, expect, it } from 'vitest'
import { lofterDetailRoutes, lofterRecommendationRoutes, lofterTagSearchRoutes } from '../../src/platform-batches/wave4/d01-lofter.ts'

const url = 'https://exampleblog.lofter.com/post/1234_2a'
const permalink = '1234_2a'
const id = '42'

describe('LOFTER public API readers', () => {
  it('reads verified Discover recommendations and rejects an empty or mismatched response', () => {
    const parse = lofterRecommendationRoutes[0]?.parse
    if (!parse) throw new Error('Missing recommendation parser')
    const entry = { blogInfo: { blogName: 'exampleblog' }, postData: { postView: {
      id: 42, postPageUrl: url, permalink, digest: '<p>作者 &amp; 作品</p><script>ignored</script>',
    } } }
    const body = (list: unknown[]) => JSON.stringify({ code: 0, data: { list } })
    expect(parse(body([entry, entry]))).toEqual([{ id, title: '作者 & 作品', summary: '作者 & 作品', url }])
    expect(() => parse(body([]))).toThrow('LOFTER returned no verified recommendations')
    expect(() => parse(body([{ ...entry, blogInfo: { blogName: 'different' } }]))).toThrow('LOFTER returned no verified recommendations')
  })

  it('requests the exact retained post and reads public text with access checks enabled', () => {
    const route = lofterDetailRoutes[0]
    if (!route) throw new Error('Missing detail route')
    const item = { id, url, title: '作者' }
    const target = route.resolve(item, 'F1')
    expect(target?.origin).toBe('https://api.lofter.com')
    expect(target?.searchParams.get('postid')).toBe(id)
    expect(target?.searchParams.get('blogdomain')).toBe('exampleblog.lofter.com')
    expect(target?.searchParams.get('checkpwd')).toBe('1')
    expect(route.postJson?.(item)).toBe('{}')
    expect(route.resolve({ ...item, id: '43' }, 'F1')).toBeUndefined()
    const post = { id: 42, blogPageUrl: url, isPublished: true, allowView: 0, needPay: false, payViewPost: false,
      fansVipPrivate: 0, fansVipPost: 0, content: '<p>正文</p><style>ignored</style><p>第二段</p>' }
    const body = (value: unknown) => JSON.stringify({ meta: { status: 200 }, response: { posts: [{ post: value }] } })
    expect(route.parse(body(post), item)).toEqual({ text: '正文 第二段', format: 'text' })
    expect(route.parse(body({ ...post, needPay: true }), item)).toBeUndefined()
    expect(route.parse(body({ ...post, blogPageUrl: url.replace('exampleblog', 'different') }), item)).toBeUndefined()
  })

  it('searches the exact tag and resolves the resulting shared-post URL to the same blog and item', () => {
    const search = lofterTagSearchRoutes[0]
    const detail = lofterDetailRoutes[0]
    if (!search || !detail) throw new Error('Missing native LOFTER route')
    const query = search.resolve('原创 & 摄影')
    expect(query.searchParams.get('method')).toBe('newTagSearch')
    expect(query.searchParams.get('tag')).toBe('原创 & 摄影')
    expect(() => search.resolve('原创\n摄影')).toThrow('Invalid LOFTER tag')
    const post = { id: 42, blogId: 4660, permalink, title: '投稿', blogPageUrl: url,
      isPublished: true, allowView: 0, needPay: false, payViewPost: false, fansVipPrivate: 0, fansVipPost: 0, content: '<p>正文</p>' }
    const hits = search.parse(JSON.stringify({ meta: { status: 200 }, response: { type: 'new', items: [{ post }] } }))
    const item = hits[0]
    if (!item) throw new Error('Missing verified tag result')
    expect(item.url).toBe('https://www.lofter.com/front/blog/post/' + permalink)
    expect(detail.resolve(item, 'F3')?.searchParams.get('blogdomain')).toBe('_blogid_4660.lofter.com')
    const body = (value: unknown) => JSON.stringify({ meta: { status: 200 }, response: { posts: [{ post: value }] } })
    expect(detail.parse(body(post), item)).toEqual({ text: '正文', format: 'text' })
    expect(detail.parse(body({ ...post, blogId: 4661 }), item)).toBeUndefined()
  })
})
