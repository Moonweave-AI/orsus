import assert from 'node:assert/strict'
import test from 'node:test'
import { eventbriteSelector, readEventbriteEvents } from '../src/eventbrite-events.mjs'

const selection = eventbriteSelector('F5', '43/91')
const published = '2026-11-05T17:30:00Z'
const updated = '2026-11-05T18:00:00Z'
const listed = { id: '1234', organizer_id: '91', organization_id: '43', name: { text: 'Public exhibition' },
  url: 'https://www.eventbrite.com/e/public-exhibition-tickets-1234?tracking=ignored', listed: true, status: 'live', published,
  summary: 'Organizer’s overview' }

function provider(responses) {
  const calls = []
  return { calls, fetcher: async (url, init) => {
    assert.equal(url.origin, 'https://www.eventbriteapi.com')
    assert.equal(init.headers.authorization, 'Bearer organizer-token')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, undefined)
    calls.push([url.pathname, Object.fromEntries(url.searchParams)])
    assert.ok(responses.length)
    return Response.json(responses.shift())
  } }
}

const page = (key, rows, continuation) => ({ [key]: rows, pagination: { has_more_items: !!continuation, ...(continuation && { continuation }) } })

test('reads distinct updated public events from a selected organizer in the signed-in account organization', async () => {
  const { calls, fetcher } = provider([
    page('organizations', [{ id: '79' }], 'organization-page-2'), page('organizations', [{ id: '43' }]),
    page('events', [listed, { ...listed, id: '9876', listed: false }, { ...listed, id: '4821', organizer_id: '2' }, { ...listed, id: '3421', invite_only: true }], 'event-page-2'),
    page('events', [{ ...listed, changed: updated }, { ...listed, id: '5462', organization_id: '80' }]),
  ])
  const items = await readEventbriteEvents(selection, 'organizer-token', fetcher)
  assert.deepEqual(items, [{ id: '1234', title: 'Public exhibition', url: 'https://www.eventbrite.com/e/public-exhibition-tickets-1234',
    publishedAt: updated, summary: 'Organizer’s overview' }])
  assert.equal(calls.length, 4)
  assert.deepEqual(calls[3], ['/v3/organizations/43/events/', { organizer_filter: '91', status: 'live,started,ended,completed', page_size: '30', continuation: 'event-page-2' }])
})

test('denies a resource outside account membership without requesting any event data', async () => {
  const { calls, fetcher } = provider([page('organizations', [{ id: '79' }])])
  await assert.rejects(readEventbriteEvents(selection, 'organizer-token', fetcher), error => error.status === 403)
  assert.deepEqual(calls.map(([path]) => path), ['/v3/users/me/organizations/'])
  assert.equal(eventbriteSelector('F2', '43/91'), undefined)
  assert.equal(eventbriteSelector('F5', 'https://www.eventbrite.com/o/example-91'), undefined)
})
