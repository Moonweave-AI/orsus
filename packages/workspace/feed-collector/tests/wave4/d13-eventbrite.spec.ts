import { expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { nativeFeedDetailRoutes, nativeFeedSearchRoutes } from '../../src/public-api.ts'
import { routes } from '../../src/routes.ts'

const origin = 'https://www.eventbrite.com'
const defaultRank = routes.find(route => route.sourceName === 'Eventbrite' && route.flow === 'F4')
const popular = getInputAdapter('Eventbrite', 'F4')
const organizer = getInputAdapter('Eventbrite', 'F5')
const detail = nativeFeedDetailRoutes.find(route => route.sourceName === 'Eventbrite' && !route.instance)
const search = nativeFeedSearchRoutes.find(route => route.sourceName === 'Eventbrite' && !route.instance)
if (!defaultRank?.parse || !popular?.readFixed || !organizer?.readFixed || !detail || detail.instance || !search || search.instance) {
  throw new Error('Missing Eventbrite public routes')
}
const parseDefaultRank = defaultRank.parse
const readPopular = popular.readFixed
const readOrganizer = organizer.readFixed

function event(id: string, name = `Event ${id}`) {
  return { id, name, eventbrite_event_id: id, _type: 'destination_event', is_protected_event: false,
    url: `${origin}/e/example-event-tickets-${id}`, published: '2026-11-06T04:00:00Z' }
}

function shelves(place: string) {
  return `<script>
    window.__SERVER_DATA__ = ${JSON.stringify({ location_slug: place, countrySlug: 'united-states',
      canonical_url: `/d/${place}/events/`, buckets: [
        { key: 'this_weekend', events: [event('9999')] },
        { key: 'popular_events', events: [event('8001'), { ...event('8002'), is_protected_event: true },
          event('8003'), event('8001', 'Duplicate'), { ...event('8004'), eventbrite_event_id: '8005' }] },
      ] })};
  </script>`
}

it('keeps the publisher’s exact Popular shelf order for the default and a selected city', async () => {
  const list = parseDefaultRank(shelves('united-states'))
  expect(list.map(row => row.id)).toEqual(['8001', '8003'])
  const url = popular.resolve('ny--new-york', 'F4')
  if (!url) throw new Error('Missing Eventbrite city')
  expect(url.href).toBe(`${origin}/d/ny--new-york/events/`)
  await expect(readPopular(url, async () => new Response(shelves('ny--new-york')))).resolves.toEqual(list)
  await expect(readPopular(url, async () => new Response(shelves('ca--san-francisco')))).rejects.toThrow('selected U.S. location')
})

it('checks the exact U.S. native keyword search before returning organic event results', () => {
  const query = 'software engineering'
  const url = search.resolve(query)
  expect(url.pathname).toBe('/d/united-states/software-engineering/')
  expect(url.searchParams.get('q')).toBe(query)
  const body = `<script>
    window.__SERVER_DATA__ = ${JSON.stringify({ current_page: 'search', location_slug: 'united-states',
      search_data: { event_search: { q: query }, events: { results: [event('8001')], promoted_results: [event('9999')] } },
    })};
  </script>`
  expect(search.parse(body, query).map(row => row.id)).toEqual(['8001'])
  expect(() => search.parse(body, 'other')).toThrow('did not match the query')
})

it('collects only live, listed events of the selected public organizer over two pages', async () => {
  const url = organizer.resolve(`${origin}/o/example-host-9123`, 'F5')
  if (!url) throw new Error('Missing Eventbrite organizer')
  const fetcher = vi.fn(async (value: RequestInfo | URL) => {
    const target = new URL(value instanceof Request ? value.url : value)
    expect(target.pathname).toBe('/api/v3/organizers/9123/events/')
    const page = Number(target.searchParams.get('page') ?? '1')
    const row = { ...event('8123'), name: { text: 'Public organizer event' }, organizer_id: '9123', listed: true,
      status: 'live', changed: '2026-11-06T04:00:00Z' }
    return Response.json({ events: page === 1 ? [row, { ...row, id: '8888', listed: false }] : [row],
      pagination: { page_number: page, has_more_items: page === 1 } })
  })
  const rows = await readOrganizer(url, fetcher)
  expect(rows).toMatchObject([{ id: '8123', title: 'Public organizer event' }])
  expect(fetcher).toHaveBeenCalledTimes(2)
  await expect(readOrganizer(url, async () => Response.json({ events: [{ organizer_id: '8' }],
    pagination: { page_number: 1, has_more_items: false } }))).rejects.toThrow('another organizer')
})

it('returns the exact visible overview and rejects mismatched event pages', () => {
  const [item] = parseDefaultRank(shelves('united-states'))
  if (!item) throw new Error('Missing ranked event')
  const body = `<link rel="canonical" href="${item.url}">
    <main><div data-testid="event-details"><h1>Exact event</h1></div><section data-testid="section-wrapper-overview">
      <div class="Overview-module__summary"><p>Full visible event text</p></div>
    </section></main>`
  expect(detail.resolve(item, 'F4')?.href).toBe(item.url)
  expect(detail.parse(body, item)).toEqual({ text: '<p>Full visible event text</p>', format: 'html' })
  expect(detail.parse(body.replace('tickets-8001', 'tickets-8008'), item)).toBeUndefined()
})
