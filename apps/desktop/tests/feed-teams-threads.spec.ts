import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { teamsThreadFeeds } from '../src/feed-sources/wave4/d13-teams-threads.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://teams.cloud.microsoft'
const AUTHZ = 'https://authsvc.teams.microsoft.com/v1.0/authz'
const TENANT = '87b89735-937d-477a-9cfb-1bf1a9cce662'
const USER = '2d760a03-8cd5-4147-8969-3c33c6101a09'
const CHANNEL = '19:exampleChannel@thread.tacv2'
const MESSAGE = '1772040539785'
const SERVICE = '/api/chatsvc/amer/v1/users/ME/conversations'
const timestamp = '2026-02-25T17:28:59.785Z'

function token(claims: Record<string, unknown>, suffix = 'signature') {
  const payload = Buffer.from(JSON.stringify({ exp: 4_102_444_800, ...claims })).toString('base64url')
  return `eyJhbGciOiJSUzI1NiJ9.${payload}.${suffix}`
}

const BEARER = token({ tid: TENANT, oid: USER })
const SKYPE = token({ skypeid: `orgid:${USER}` })

function browser(fetch: typeof globalThis.fetch, url = `${ORIGIN}/v2/`) {
  const dom = new JSDOM('', { url, runScripts: 'outside-only' })
  const session = (value: string) => { dom.window.document.cookie = 'authtoken=' + encodeURIComponent(`Bearer=${value}`) }
  session(BEARER)
  Object.assign(dom.window, { fetch, TextDecoder })
  const page = feedPageFixture({
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { page, dom, session }
}

function selected() {
  const command = teamsThreadFeeds[0]?.commands.F2
  if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Teams followed-thread reader')
  return { command, actor: command.authPage }
}

function exchange(discovery = 'https://teams.microsoft.com/api/chatsvc/amer', skypeToken = SKYPE) {
  return Response.json({ tokens: { skypeToken }, regionGtms: { chatServiceAfd: discovery } })
}

const thread = { conversationid: '48:threads', clumpId: CHANNEL, secondaryReferenceId: `T_${CHANNEL}_P_${MESSAGE}_Threads`, originalarrivaltime: timestamp }

it('reads native followed channel threads with a positive Teams tenant and actor', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    const headers = new Headers(init?.headers)
    expect(init?.credentials).toBe('omit')
    expect(init?.redirect).toBe('error')
    expect(headers.get('authorization')).toBe(`Bearer ${BEARER}`)
    if (url.href === AUTHZ) {
      expect(init?.method).toBe('POST')
      expect(init?.body).toBe('{}')
      expect(headers.get('authentication')).toBeNull()
      return exchange()
    }
    expect(url.origin).toBe(ORIGIN)
    expect(init?.method).toBe('GET')
    expect(headers.get('authentication')).toBe(`skypetoken=${SKYPE}`)
    if (url.pathname === `${SERVICE}/48%3Athreads/messages`) {
      expect(url.searchParams.get('view')).toBe('msnp24Equivalent|supportsMessageProperties')
      expect(url.searchParams.get('pageSize')).toBe('12')
      return Response.json({ messages: [thread, thread, { ...thread, conversationid: '48:saved' }, { ...thread, clumpId: 'not-a-channel' }] })
    }
    if (url.pathname === `${SERVICE}/${encodeURIComponent(CHANNEL)}/messages/${MESSAGE}`) return Response.json({
      id: MESSAGE, conversationid: CHANNEL, messagetype: 'RichText/Html',
      content: '<p>Followed thread &amp; reply <a href="https://private.example/secret">details</a>.</p><script>ignored</script>',
      properties: { subject: 'Announcement' },
    })
    throw new Error('Unexpected Teams request')
  })
  const { page, dom } = browser(fetch)
  try {
    const { command, actor } = selected()
    expect(command.authentication).toBe('required')
    await expect(actor.verifyActor(page)).resolves.toBe(`${TENANT}:${USER}`)
    await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toEqual([{
      id: `${CHANNEL}:${MESSAGE}`, title: 'Announcement', publishedAt: timestamp,
      url: `${ORIGIN}/l/message/${encodeURIComponent(CHANNEL)}/${MESSAGE}?tenantId=${TENANT}`,
      content: { format: 'text', text: 'Followed thread & reply details.' },
    }])
    expect(fetch).toHaveBeenCalledTimes(4)
  } finally {
    dom.window.close()
  }
})

it('rejects an unauthorized or switched session and never sends credentials to a discovery host', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { page, dom, session } = browser(fetch)
  const foreign = browser(fetch, 'https://wrong.example/v2/')
  try {
    const { command, actor } = selected()
    const read = () => command.read({ page, args: {}, fetch: vi.fn() })
    await expect(actor.verifyActor(foreign.page)).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(exchange('https://other.example/api/chatsvc/amer'))
    await expect(read()).rejects.toThrow('Invalid Teams chat service discovery')
    fetch.mockResolvedValueOnce(exchange(undefined, token({ skypeid: 'orgid:wrong-actor' })))
    await expect(read()).rejects.toThrow('Teams authorization did not verify the same actor')
    expect(fetch.mock.calls.map(([target]) => target)).toEqual([AUTHZ, AUTHZ, AUTHZ])
    fetch.mockResolvedValueOnce(exchange()).mockImplementationOnce(async () => {
      session(token({ tid: TENANT, oid: USER }, 'replacement'))
      return Response.json({ messages: [] })
    })
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally {
    dom.window.close()
    foreign.dom.window.close()
  }
})
