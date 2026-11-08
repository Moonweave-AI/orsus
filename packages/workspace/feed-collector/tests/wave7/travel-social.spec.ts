/** Native recommendation, pagination completeness and exact-publication identity checks. */
import { describe, expect, it, vi } from 'vitest'
import { parseQyerBiuHot, parseQyerBiuPublication, parseYelpCollectionDocument, parseYelpFeaturedCollections,
  qyerBiuActor, qyerBiuFollows, readQyerBiuCreator, resolveQyerBiu, resolveYelpCollection, resolveYelpDiscoverCity,
  travelSocialQyerDetail, travelSocialYelpDetail } from '../../src/platform-batches/wave7/travel-social.ts'

const key = 'UH9DzHE3oTSddrFfTCID-Q'
const url = `https://www.yelp.com/collection/${key}`
const city = new URL('https://www.yelp.com/collections/city/los-angeles-ca-us')
const identity = { id: `collection:${key}`, url, title: 'Vegetarian takeout' }
const native = { id: key, url: `/collection/${key}`, name: 'Vegetarian takeout', isPublic: true, itemCount: 2, owner: { displayName: 'Yelp' } }
function yelp(page: string, props: object, path: string, rows = '') {
  const state = JSON.stringify({ locale: 'en_US', requestPath: path, routeParams: { city_alias: 'los-angeles-ca-us' }, legacyProps: props }).replaceAll('&', '&amp;')
  return `<script type="application/json" data-hypernova-key="yelp__${page}__dynamic"><!--${state}--></script>${rows}`
}
function collection(count = 2, changed = native) {
  return yelp('GondolaCollection', { collection: changed, itemCount: 2 }, `/collection/${key}/Display-slug`,
    `<div data-testid="collection-items-section"><ul>${Array.from({ length: count }, (_, i) => `<li><div data-testid="collection-item-row"><a href="/biz/place-${i}">Place ${i}</a><span>4.5 stars</span><button>Save</button><script>tracking()</script></div></li>`).join('')}</ul></div>`)
}
const biuKey = 'pubACr5Kb-IU1ZADRhFR5Q'
const biu = { id: `biu:${biuKey}`, url: `https://biu.qyer.com/p/${biuKey}.html` }
const row = { id: 2788028, type: 'biu', cryptId: biuKey, url: biu.url, username: '月亮的环游记', title: '哈尔滨游记\n\n完整末段。' }
function qyerState(data: object, actor = 0) { return { userInfo: { uid: actor }, renderData: { data } } }
function qyer(data: object, actor = 0) { return `<script>window.__INITIAL_STATE__=${JSON.stringify(qyerState(data, actor))};(function(){})();</script>` }
function hot(sort = 'hot', list: object[] = [row]) { return qyer({ current_sort: sort, current_tag: '', list }) + '<span class="main-flow_sortby-hot sortby-current">热门</span>' }
const publication = { cryptId: biuKey, status: '1', uid: '13797876', username: row.username, create_time: '1779273226', content: row.title,
  share_url: `https://m.qyer.com/feeds/p/${biuKey}.html` }

describe('Yelp public city recommendations', () => {
  it('requires the selected city and native public Featured collection identities', () => {
    expect(resolveYelpDiscoverCity('los-angeles-ca-us')).toEqual(city)
    expect(resolveYelpDiscoverCity(city.href + '?city=another')).toBeUndefined()
    expect(resolveYelpCollection(url + '/Display-slug')).toEqual({ id: identity.id, url })
    const page = yelp('GondolaDiscoverCollections', { displayLocation: 'Los Angeles', collectionSections: [{ sectionName: 'Featured', collections: [native] }] }, city.pathname)
    expect(parseYelpFeaturedCollections(page, city)).toEqual([{ ...identity, title: native.name, summary: 'Public Discover · Featured · Los Angeles · Yelp' }])
    expect(() => parseYelpFeaturedCollections(page, new URL('https://www.yelp.com/collections/city/another-city'))).toThrow('another Discover city')
    expect(() => parseYelpFeaturedCollections(page.replace('"isPublic":true', '"isPublic":false'), city)).toThrow('Invalid Yelp Featured')
    expect(() => parseYelpFeaturedCollections(page.replace('Featured', 'Coffee &amp; Tea'), city)).toThrow('recommendations unavailable')
  })

  it('only exposes full text when every native business row has loaded', () => {
    expect(parseYelpCollectionDocument(collection(1), identity)).toMatchObject({ expectedCount: 2, loadedCount: 1 })
    expect(parseYelpCollectionDocument(collection(1), identity).content).toBeUndefined()
    const full = parseYelpCollectionDocument(collection(), identity)
    expect(full.content?.text).toContain('2. Place 1')
    expect(full.content?.text).not.toMatch(/Save|tracking/)
    expect(travelSocialYelpDetail.resolve(identity, 'F1')).toBeUndefined()
    expect(travelSocialYelpDetail.parse(collection(1), identity)).toBeUndefined()
    expect(travelSocialYelpDetail.desktopFallbackOnMissingBody?.('', identity)).toBe(true)
    expect(() => parseYelpCollectionDocument(collection(2, { ...native, id: 'another' }), identity)).toThrow('another public collection')
    expect(() => parseYelpCollectionDocument(collection(0), identity)).toThrow('business rows unavailable')
    const talk = { id: 'topic:123', title: 'Talk', url: 'https://www.yelp.com/topic/los-angeles-talk' }
    expect(travelSocialYelpDetail.resolve(talk, 'F1')).toBeUndefined()
  })
})

describe('Qyer native Biu hot publications', () => {
  it('uses the selected hot view in native order and rejects latest/editorial/empty views', () => {
    expect(parseQyerBiuHot(hot())).toEqual([{ ...biu, title: '哈尔滨游记', summary: 'Biu · 热门 · #1 · 月亮的环游记' }])
    expect(() => parseQyerBiuHot(hot('new'))).toThrow('hot page unavailable')
    expect(() => parseQyerBiuHot(hot('hot', []))).toThrow('hot page unavailable')
    expect(() => parseQyerBiuHot(hot().replace('sortby-current', ''))).toThrow('hot page unavailable')
    expect(() => parseQyerBiuHot(hot('hot', [row, row]))).toThrow('Invalid Qyer Biu')
    expect(resolveQyerBiu(biu.url + '?id=other')).toBeUndefined()
  })

  it('reads full native text only after publication identity and published status agree', () => {
    expect(parseQyerBiuPublication(qyer(publication), biu)).toMatchObject({ ...biu, title: '哈尔滨游记', content: { format: 'text', text: row.title } })
    expect(travelSocialQyerDetail.resolve({ ...biu, title: '哈尔滨游记' }, 'F4')?.href).toBe(biu.url)
    expect(travelSocialQyerDetail.parse(qyer(publication), { ...biu, title: '哈尔滨游记' })?.text).toBe(row.title)
    expect(() => parseQyerBiuPublication(qyer({ ...publication, status: '0' }), biu)).toThrow('another published')
    expect(() => parseQyerBiuPublication(qyer({ ...publication, cryptId: key }), biu)).toThrow('another published')
    expect(() => parseQyerBiuPublication(qyer({ ...publication, share_url: 'https://example.com/' }), biu)).toThrow('another published')
  })

  it('reads the selected author through the current native post endpoint and retains full publications', async () => {
    const post = { ...publication, type: '1' }
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error_code: 0, data: [post] }))
    const items = await readQyerBiuCreator(publication.uid, fetcher)
    expect(items).toMatchObject([{ ...biu, title: '哈尔滨游记', content: { format: 'text', text: row.title } }])
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://biu.qyer.com/u/post?ajaxID=5c2dd9d1c6c2a5a429475f48', expect.objectContaining({
      method: 'POST', body: 'ajaxID=5c2dd9d1c6c2a5a429475f48&uid=13797876&page=1&count=3',
    }))
    fetcher.mockResolvedValueOnce(Response.json({ error_code: 0, data: [{ ...post, uid: '999' }] }))
    await expect(readQyerBiuCreator(publication.uid, fetcher)).rejects.toThrow('another author')
    fetcher.mockResolvedValueOnce(Response.json({ error_code: 0, data: [] }))
    await expect(readQyerBiuCreator(publication.uid, fetcher)).rejects.toThrow('publications unavailable')
    fetcher.mockResolvedValueOnce(new Response('retired prefix', { status: 404 }))
    await expect(readQyerBiuCreator(publication.uid, fetcher)).rejects.toThrow('HTTP 404')
  })

  it('requires the same native account and positive follow membership for the exact author publication', () => {
    const data = { ...publication, lUid: 42, follow: true }
    expect(qyerBiuActor(qyerState(data))).toBeNull()
    expect(qyerBiuFollows(qyerState(data, 42), publication.uid, '42', biu)).toBe(true)
    expect(qyerBiuFollows(qyerState({ ...data, follow: false }, 42), publication.uid, '42', biu)).toBe(false)
    expect(() => qyerBiuFollows(qyerState(data, 43), publication.uid, '42', biu)).toThrow('account or author changed')
    expect(() => qyerBiuFollows(qyerState({ ...data, uid: '999' }, 42), publication.uid, '42', biu)).toThrow('account or author changed')
  })
})
