import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { wave4D09Feeds } from '../src/feed-sources/wave4/d09.ts'
import { wave1Feeds } from '../src/feed-sources/wave1/registry.ts'

const ORIGIN = 'https://substack.com'
const SUBSCRIPTIONS = '/api/v1/subscriptions/page_v2'
const OVERRIDES = '/api/v1/notification_settings/delivery'
const publication = (id: number, subdomain: string) => ({ id, subdomain, name: `Publication ${id}` })
const subscription = (id: number, emailDisabled: boolean, user = 42) => ({
  publication_id: id, user_id: user, membership_state: 'free_signup', email_disabled: emailDisabled,
})
const actor = (id: number, preference: string) => new Response(`<script type="application/json" id="preloads-json">${JSON.stringify({
  user: { id, post_notification_preference: preference },
})}</script>`)

function source() {
  const command = wave4D09Feeds.find(value => value.sourceName === 'Substack邮件订阅')?.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing Substack email subscriptions reader')
  return command
}

it('reads active email subscriptions and exact content-delivery overrides through the verified Substack account', async () => {
  expect(wave1Feeds.some(value => value.sourceName === 'Substack邮件订阅')).toBe(false)
  const command = source()
  const sessionFetch = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe(ORIGIN)
    expect(init?.method ?? 'GET').toBe('GET')
    if (url.pathname === '/saved') return actor(42, 'all')
    if (url.pathname === OVERRIDES) return Response.json({ publication_ids_with_overrides: [3, 4] })
    if (url.pathname === SUBSCRIPTIONS && !url.search) return Response.json({
      publications: [publication(1, 'one'), publication(2, 'two')],
      subscriptions: [subscription(1, false), subscription(2, true)], nextCursor: 'next / page',
    })
    if (url.pathname === SUBSCRIPTIONS && url.searchParams.get('cursor') === 'next / page') return Response.json({
      publications: [publication(3, 'three'), publication(4, 'four')],
      subscriptions: [subscription(3, true), subscription(4, false)],
    })
    if (url.pathname === '/api/v1/notification_settings/publication/3/delivery/config') return Response.json({
      content_sections: [{ sub_sections: [{ mediums: ['email', 'push'] }] }],
    })
    if (url.pathname === '/api/v1/notification_settings/publication/4/delivery/config') return Response.json({
      content_sections: [{ sub_sections: [{ mediums: ['push'] }] }], other_sections: [{ sub_sections: [{ mediums: ['email'] }] }],
    })
    throw new Error('Unexpected Substack request')
  })
  await expect(command.authCookies?.verifyActor?.(sessionFetch, ORIGIN)).resolves.toBe('42')
  expect(command.authentication).toBe('required')
  await expect(command.read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })).resolves.toEqual([
    { id: '1', title: 'Publication 1', url: 'https://one.substack.com/' },
    { id: '3', title: 'Publication 3', url: 'https://three.substack.com/' },
  ])
  expect(sessionFetch.mock.calls.map(([target]) => requestUrl(target))).toEqual([
    `${ORIGIN}/saved`, `${ORIGIN}/saved`, `${ORIGIN}${OVERRIDES}`, `${ORIGIN}${SUBSCRIPTIONS}`,
    `${ORIGIN}${SUBSCRIPTIONS}?cursor=next+%2F+page`, `${ORIGIN}/api/v1/notification_settings/publication/3/delivery/config`,
    `${ORIGIN}/api/v1/notification_settings/publication/4/delivery/config`, `${ORIGIN}/saved`,
  ])
})

it('honors the app-only default and discards revoked, switched or mixed-account results', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
  const read = () => source().read({ page: null, args: {}, fetch: vi.fn(), sessionFetch })
  const overrides = () => Response.json({ publication_ids_with_overrides: [] })
  const page = (user = 42) => Response.json({ publications: [publication(1, 'one')], subscriptions: [subscription(1, false, user)] })
  sessionFetch.mockResolvedValueOnce(actor(42, 'push')).mockResolvedValueOnce(overrides())
    .mockResolvedValueOnce(page()).mockResolvedValueOnce(actor(42, 'push'))
  await expect(read()).resolves.toEqual([])
  sessionFetch.mockResolvedValueOnce(actor(42, 'email')).mockResolvedValueOnce(overrides())
    .mockResolvedValueOnce(page()).mockResolvedValueOnce(actor(43, 'email'))
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  sessionFetch.mockResolvedValueOnce(actor(42, 'email')).mockResolvedValueOnce(overrides()).mockResolvedValueOnce(page(43))
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  sessionFetch.mockResolvedValueOnce(actor(42, 'email')).mockResolvedValueOnce(new Response(null, { status: 401 }))
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
