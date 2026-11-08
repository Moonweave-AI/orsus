import { describe, expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'

const ORIGIN = 'https://www.linkedin.com'
const TOPIC = ORIGIN + '/top-content/innovation/ai-trends-and-innovations/ai-use-cases/'
const OTHER = ORIGIN + '/top-content/career/career-advancement-tips/career-goals/'

function post(id: string, position: number, topic = TOPIC) {
  return { '@type': 'SocialMediaPosting', url: `${ORIGIN}/posts/author_caption-activity-${id}-KwQ4`, position,
    articleBody: `Original post ${id}\nFull text.`, datePublished: '2026-06-10T15:30:00.000Z',
    isPartOf: { '@type': 'CollectionPage', url: topic } }
}

function document(posts: readonly ReturnType<typeof post>[], activities: readonly string[], canonical = TOPIC) {
  const collection = { '@context': 'https://schema.org', '@type': 'CollectionPage', url: canonical,
    publisher: { '@type': 'Organization', name: 'LinkedIn' }, name: 'AI use cases', hasPart: posts }
  return `<link rel="canonical" href="${canonical}">
    <script type="application/ld+json">${JSON.stringify(collection)}</script><main>
    <p>AI summary of the selected posts</p>
    ${activities.map(id => `<article class="keyword-landing-page__post" data-featured-activity-urn="urn:li:activity:${id}"
      data-activity-urn="urn:li:activity:${id}">Rendered preview</article>`).join('')}</main>`
}

function adapter() {
  const source = getInputAdapter('LinkedIn', 'F4')
  if (!source?.readFixed) throw new Error('Missing LinkedIn Top Content route')
  return { source, read: source.readFixed }
}

describe('LinkedIn Top Content rankings', () => {
  it('uses the selected topic and the publisher’s numeric positions for member posts', async () => {
    const { source, read } = adapter()
    const url = source.resolve(TOPIC + '?trk=keyword-landing-homepage_l3_topic', 'F4')
    expect(url?.href).toBe(TOPIC)
    const body = document([post('11', 3), post('12', 1)], ['11', '12', '13'])
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body))
    await expect(read(url!, fetcher)).resolves.toEqual([
      { id: '12', title: 'Original post 12', url: `${ORIGIN}/posts/author_caption-activity-12-KwQ4`,
        summary: '#1 · LinkedIn Top Content · AI use cases', publishedAt: '2026-06-10T15:30:00.000Z',
        content: { text: 'Original post 12\nFull text.', format: 'text' } },
      { id: '11', title: 'Original post 11', url: `${ORIGIN}/posts/author_caption-activity-11-KwQ4`,
        summary: '#3 · LinkedIn Top Content · AI use cases', publishedAt: '2026-06-10T15:30:00.000Z',
        content: { text: 'Original post 11\nFull text.', format: 'text' } },
    ])
    expect(fetcher).toHaveBeenCalledWith(url, { headers: { accept: 'text/html' } })
  })

  it.each([
    [document([post('11', 1)], ['12']), 'Invalid ranked LinkedIn member post'],
    [document([post('11', 1, OTHER)], ['11']), 'Invalid ranked LinkedIn member post'],
    [document([post('11', 1), post('12', 1)], ['11', '12']), 'Invalid ranked LinkedIn member post'],
    [document([post('11', 1)], ['11'], OTHER), 'Missing LinkedIn Top Content topic'],
  ])('rejects inconsistent rank, story identity, or topic data', async (body, message) => {
    const { read } = adapter()
    await expect(read(new URL(TOPIC), vi.fn<typeof fetch>().mockResolvedValue(new Response(body)))).rejects.toThrow(message)
  })

  it('rejects category indexes and unrelated public routes', () => {
    const { source } = adapter()
    expect(source.resolve(ORIGIN + '/top-content/innovation/ai-trends-and-innovations/', 'F4')).toBeUndefined()
    expect(source.resolve(ORIGIN + '/news/story/title-12345', 'F4')).toBeUndefined()
    expect(source.resolve(TOPIC.replace('www.linkedin.com', 'example.org'), 'F4')).toBeUndefined()
  })
})
