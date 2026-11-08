/** Rejection of neighboring homepage sections and unrelated subscription records. */
import { expect, it } from 'vitest'
import { semanticPublicF1Routes, semanticPublicF2Inputs, semanticPublicDetailRoutes } from '../src/platform-batches/wave4/semantic-public-f1f2.ts'

const mix = {
  key: '/selected-user/episode/', url: 'https://www.mixcloud.com/selected-user/episode/',
  name: 'Published mix', description: 'Mix description', user: { username: 'selected-user' },
}

it.each([
  ['Kakao Brunchstory', `<section data-section="recommend"><h2>RECOMMENDED ARTICLES</h2>
    <a class="recommended-card" data-tiara-layer="recommend" data-tiara-ordnum="0" href="/@writer/123">
      <strong class="recommended-card-title">Article</strong><p class="recommended-card-desc">Excerpt</p></a></section>`,
  'RECOMMENDED ARTICLES', 'Popular this week', '/@writer/123'],
  ['Bahamut巴哈姆特', `<a class="BH-master_tag1now">精選閣樓</a><div class="detailed-mode-box">
    <div class="platform-info-box hall"><h1><a href="/artwork.php?sn=123">Artwork</a></h1>
    <a class="btn-icon" title="精選閣樓"></a></div></div>`, '精選閣樓', '最新創作', '123'],
  ['Mixcloud', `<div data-sentry-component="Shelf"><h2>Featured</h2><div data-sentry-component="AudioCardSquare">
    <a href="/selected-user/">Selected user</a><a href="/selected-user/episode/">Mix</a></div></div>`,
  'Featured', 'Latest', mix.key],
] as const)('reads only the labeled %s recommendation view', async (name, body, label, other, id) => {
  const route = semanticPublicF1Routes.find(value => value.sourceName === name)?.read
  if (!route) throw new Error(`Missing ${name} recommendation route`)
  await expect(route.collect(async () => new Response(body))).resolves.toMatchObject([{ id }])
  await expect(route.collect(async () => new Response(body.replace(label, other)))).rejects.toThrow(/Missing/)
})

it('reads mixes by the selected creator and rejects the creator roster or another creator’s mix', async () => {
  const adapter = semanticPublicF2Inputs.find(([name]) => name === 'Mixcloud')?.[1]
  const url = adapter?.resolve('selected-user', 'F2')
  if (!adapter?.readFixed || !url) throw new Error('Missing Mixcloud creator reader')
  expect(url.pathname).toBe('/selected-user/cloudcasts/')
  await expect(adapter.readFixed(url, async () => Response.json({ data: [mix] }))).resolves.toMatchObject([{ id: mix.key }])
  await expect(adapter.readFixed(url, async () => Response.json({ data: [mix.user] }))).rejects.toThrow('Invalid Mixcloud creator mix')
  await expect(adapter.readFixed(url, async () => Response.json({ data: [{ ...mix, user: { username: 'another' } }] })))
    .rejects.toThrow('Invalid Mixcloud creator mix')

  const detail = semanticPublicDetailRoutes[0]
  if (!detail) throw new Error('Missing Mixcloud mix detail reader')
  const retained = { id: mix.key, title: mix.name, url: mix.url }
  expect(detail.resolve(retained, 'F1')?.href).toBe(`https://api.mixcloud.com${mix.key}`)
  expect(detail.parse(JSON.stringify(mix), retained)).toEqual({ format: 'text', text: mix.description })
  expect(detail.parse(JSON.stringify({ ...mix, key: '/selected-user/other/', url: 'https://www.mixcloud.com/selected-user/other/' }), retained))
    .toBeUndefined()
})

it('retains only verified episodes of the selected Apple Podcasts show', async () => {
  const adapter = semanticPublicF2Inputs.find(([name]) => name === 'Apple Podcasts')?.[1]
  const url = adapter?.resolve('123', 'F2')
  if (!adapter?.readFixed || !url) throw new Error('Missing Apple Podcasts episode reader')
  const show = { kind: 'podcast', trackId: 123 }
  const episode = { kind: 'podcast-episode', trackId: 456, collectionId: 123, trackName: 'Episode',
    trackViewUrl: 'https://podcasts.apple.com/us/podcast/show/id123?i=456', description: 'Episode notes' }
  expect(url.searchParams.get('entity')).toBe('podcastEpisode')
  await expect(adapter.readFixed(url, async () => Response.json({ results: [show, episode] })))
    .resolves.toMatchObject([{ id: '456', summary: 'Episode notes' }])
  await expect(adapter.readFixed(url, async () => Response.json({ results: [show] }))).resolves.toEqual([])
  await expect(adapter.readFixed(url, async () => Response.json({ results: [{ ...show, trackId: 99 }, episode] })))
    .rejects.toThrow('different show')
  await expect(adapter.readFixed(url, async () => Response.json({ results: [show, { ...episode, collectionId: 99 }] })))
    .rejects.toThrow('Invalid Apple Podcasts episode identity')
})
