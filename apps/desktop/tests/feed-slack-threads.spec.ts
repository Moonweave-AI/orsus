import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { slackThreadFeeds } from '../src/feed-sources/wave4/d13-slack-threads.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://app.slack.com'
const TEAM = 'T0123456789'
const USER = 'U0123456789'
const PUBLIC = 'C0123456789'
const PRIVATE = 'C9876543210'
const TOKEN = 'xoxc-fixture-slack-browser-token'
const CURRENT_TS = '1700000200.000000'
const ROOT_TS = '1700000000.000000'

function selected() {
  const command = slackThreadFeeds[0]?.commands.F2
  if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Slack followed-thread reader')
  return { command, actor: command.authPage }
}

function browser(fetch: typeof globalThis.fetch, url = `${ORIGIN}/client/${TEAM}`) {
  const dom = new JSDOM('', { url, runScripts: 'outside-only' })
  const session = (token: string) => {
    dom.window.localStorage.setItem('localConfig_v2', JSON.stringify({
      teams: { [TEAM]: { id: TEAM, token, url: 'https://example-workspace.slack.com/' } },
    }))
  }
  session(TOKEN)
  Object.assign(dom.window, { fetch, TextDecoder })
  const page = feedPageFixture({
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { page, dom, session }
}

const root = (channel: string, text: string) => ({
  root_msg: { channel, text, ts: ROOT_TS, thread_ts: ROOT_TS, latest_reply: CURRENT_TS },
  unread_replies: [{ thread_ts: ROOT_TS, text: 'Approved' }, { thread_ts: '1700000001.000000', text: 'Unrelated' }],
})

function auth(user = USER, team = TEAM) {
  return Response.json({ ok: true, team_id: team, user_id: user, url: 'https://example-workspace.slack.com/' })
}

it('reads the native thread view, keeps public channel content, and sends the browser token only to Slack', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL((typeof target === 'string' ? target : target instanceof URL ? target.href : target.url))
    const body: unknown = init?.body
    if (typeof body !== 'string' && !(body instanceof URLSearchParams) && !(body instanceof dom.window.URLSearchParams)) {
      throw new Error('Expected a form request body')
    }
    const params = new URLSearchParams(typeof body === 'string' ? body : body.toString())
    expect(url.origin).toBe(ORIGIN)
    expect(init?.credentials).toBe('same-origin')
    expect(init?.redirect).toBe('error')
    expect(init?.method).toBe('POST')
    expect(params.get('token')).toBe(TOKEN)
    if (url.pathname === '/api/auth.test') return auth()
    if (url.pathname === '/api/subscriptions.thread.getView') {
      if (params.has('current_ts')) {
        expect(params.get('current_ts')).toBe(CURRENT_TS)
        return Response.json({ ok: true, threads: [], has_more: false })
      }
      return Response.json({ ok: true, has_more: true, threads: [
        root(PUBLIC, 'Deployment <https://example.org/?token=private-value|notes>'),
        root(PRIVATE, 'Private channel text'), root('D0123456789', 'Direct message'),
      ] })
    }
    if (url.pathname === '/api/conversations.info') {
      const channel = params.get('channel')
      expect([PUBLIC, PRIVATE]).toContain(channel)
      return Response.json({ ok: true, channel: { id: channel, is_channel: true, is_private: channel === PRIVATE } })
    }
    throw new Error('Unexpected Slack request')
  })
  const { page, dom } = browser(fetch)
  try {
    const { command, actor } = selected()
    expect(command.authentication).toBe('required')
    await expect(actor.verifyActor(page)).resolves.toBe(`${TEAM}:${USER}`)
    await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toEqual([{
      id: `${TEAM}:${PUBLIC}:${ROOT_TS}`, title: 'Deployment notes',
      url: `https://example-workspace.slack.com/archives/${PUBLIC}/p1700000000000000`,
      publishedAt: new Date(Number(CURRENT_TS) * 1000).toISOString(), content: { format: 'text', text: 'Deployment notes\nApproved' },
    }])
    expect(fetch.mock.calls.map(([target]) => new URL((typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)).pathname)).toEqual([
      '/api/auth.test', '/api/auth.test', '/api/subscriptions.thread.getView', '/api/conversations.info',
      '/api/conversations.info', '/api/subscriptions.thread.getView', '/api/auth.test',
    ])
  } finally {
    dom.window.close()
  }
})

it('discards followed threads when the selected workspace or signed-in actor changes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { page, dom, session } = browser(fetch)
  const foreign = browser(fetch, `https://wrong.example/client/${TEAM}`)
  try {
    const { command, actor } = selected()
    const read = () => command.read({ page, args: {}, fetch: vi.fn() })
    await expect(actor.verifyActor(foreign.page)).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'not_authed' }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(auth(USER, 'T9876543210'))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(auth()).mockResolvedValueOnce(Response.json({ ok: true, threads: [] }))
      .mockResolvedValueOnce(auth('U9876543210'))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(auth()).mockImplementationOnce(async () => {
      session('xoxc-other-slack-browser-token')
      return Response.json({ ok: true, threads: [] })
    }).mockResolvedValueOnce(auth())
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally {
    dom.window.close()
    foreign.dom.window.close()
  }
})
