/** The public Yelp reader follows native pagination and preserves exact collection identity. */
import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, FeedUnavailableError } from '../../src/feed-descriptor.ts'
import { travelSocialFeeds } from '../../src/feed-sources/wave7/travel-social.ts'
import { loadOpenCliCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'

const key = 'UH9DzHE3oTSddrFfTCID-Q'
const url = `https://www.yelp.com/collection/${key}`
const native = { id: key, url: `/collection/${key}`, name: 'Vegetarian takeout', isPublic: true, itemCount: 4, owner: { displayName: 'Yelp' } }
function collection(count: number, expected = 4) {
  const state = { locale: 'en_US', requestPath: `/collection/${key}/Display-slug`, legacyProps: { collection: { ...native, itemCount: expected }, itemCount: expected } }
  return `<script type="application/json" data-hypernova-key="yelp__GondolaCollection__dynamic"><!--${JSON.stringify(state)}--></script>
    <div data-testid="collection-left-pane"></div><div data-testid="collection-items-section"><ul>${Array.from({ length: count }, (_, i) =>
      `<li><div data-testid="collection-item-row"><a href="/biz/place-${i}">Place ${i}</a></div></li>`).join('')}</ul></div>`
}
function browser(initial: string, next?: string, redirected?: string) {
  let dom: JSDOM | undefined
  const waits: string[] = []
  const set = (html: string, target: string) => { dom?.window.close(); dom = new JSDOM(html, { url: redirected ?? target, runScripts: 'outside-only' }); dom.window.HTMLElement.prototype.scrollTo = () => {}; const boot = [...dom.window.document.scripts].find(node => node.textContent?.startsWith('window.__INITIAL_STATE__=')); if (boot) dom.window.eval(boot.textContent ?? '') }
  const methods = {
    async goto(target: string) { set(initial, target) },
    async wait(options: { selector: string }) { waits.push(options.selector); if (next) set(next, url); else throw new Error('Native page did not load') },
    async evaluate(script: string | ((arg: unknown) => unknown), arg?: unknown) {
      if (!dom) throw new Error('No browser document')
      return dom.window.eval(typeof script === 'string' ? script : `(${script.toString()})(${JSON.stringify(arg)})`)
    },
  }
  const page = new Proxy({} as IPage, { get(_target, key) {
    if (!(key in methods)) throw new Error(`Unexpected browser operation: ${String(key)}`)
    const method: unknown = Reflect.get(methods, key)
    return method
  } })
  return { page, waits, close: () => dom?.window.close() }
}
function detail() {
  const command = travelSocialFeeds[0]?.detail?.command
  if (command?.driver !== 'local') throw new Error('Missing Yelp collection detail')
  return command
}

describe('Yelp native collection pagination', () => {
  it('waits for the native next page and returns all businesses before declaring full content', async () => {
    const current = browser(collection(2), collection(4))
    try {
      const result = await detail().read({ page: current.page, args: { url }, fetch })
      expect(current.waits).toEqual(['[data-testid="collection-items-section"] li:nth-child(4) [data-testid="collection-item-row"]'])
      expect(result).toEqual([{ id: `collection:${key}`, url, title: native.name,
        content: { format: 'text', text: 'Vegetarian takeout\n\n1. Place 0\nPlace 0\nhttps://www.yelp.com/biz/place-0\n\n2. Place 1\nPlace 1\nhttps://www.yelp.com/biz/place-1\n\n3. Place 2\nPlace 2\nhttps://www.yelp.com/biz/place-2\n\n4. Place 3\nPlace 3\nhttps://www.yelp.com/biz/place-3' } }])
    } finally { current.close() }
  })

  it('rejects changed counts, no progress and provider verification without partial success', async () => {
    for (const next of [collection(4, 5), collection(2)]) {
      const current = browser(collection(2), next)
      try { await expect(detail().read({ page: current.page, args: { url }, fetch })).rejects.toThrow('changed during pagination') }
      finally { current.close() }
    }
    const challenge = browser('<title>yelp.com</title><script src="https://ct.captcha-delivery.com/c.js"></script>')
    try {
      await expect(detail().read({ page: challenge.page, args: { url }, fetch }))
        .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
    }
    finally { challenge.close() }
  })

  it('uses an explicit city resource and only permits the selected verification destination', async () => {
    const source = travelSocialFeeds[0]
    const command = source?.commands.F1
    if (command?.driver !== 'local') throw new Error('Missing public recommendations')
    expect(command.authentication).toBe('anonymous')
    expect(command.input?.argument).toBe('community')
    const route = source?.publicVerificationRoute
    const target = route?.target('detail', url)
    expect(target?.href).toBe(url)
    expect(route?.allowsNavigation(new URL(url + '/Display-slug?dd_referrer=city'), new URL(url), null)).toBe(true)
    expect(route?.allowsNavigation(new URL(url.replace(key, 'hFrFBXS6nfcj4-tVappN-Q')), new URL(url), null)).toBe(false)
  })
})

it('loads the registered public recommendation selector through the normal command adapter', async () => {
  const source = openCliFeedDescriptors.find(source => source.sourceName === 'Yelp')
  const command = source?.commands.F1
  if (!command) throw new Error('Missing registered Yelp recommendations')
  const loaded = await loadOpenCliCommand(command)
  expect(loaded.access).toBe('read')
  expect(loaded.args.some(arg => arg.name === 'community')).toBe(true)
})

it('requires native follow membership and the same account before returning selected Qyer author updates', async () => {
  const command = travelSocialFeeds[1]?.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing Qyer followed author reader')
  const uid = '13797876'
  const cryptId = 'pubACr5Kb-IU1ZADRhFR5Q'
  const post = { uid, username: 'Author', status: '1', type: '1', cryptId, create_time: '1779273226',
    share_url: `https://m.qyer.com/feeds/p/${cryptId}.html`, content: 'Complete native publication.' }
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error_code: 0, data: [post] }))
  const document = (actor: number, follow: boolean) => `<script>window.__INITIAL_STATE__=${JSON.stringify({
    userInfo: { uid: actor }, renderData: { data: { ...post, lUid: actor, follow } },
  })};(function(){})();</script>`
  const followed = browser(document(42, true))
  const unfollowed = browser(document(42, false))
  const another = browser(document(43, true))
  try {
    await expect(command.read({ page: followed.page, args: { account: uid }, fetch: fetcher }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetcher).not.toHaveBeenCalled()
    await expect(command.read({ page: followed.page, args: { account: uid }, fetch: fetcher, actor: '42' })).resolves.toMatchObject([
      { id: `biu:${cryptId}`, content: { text: post.content } },
    ])
    await expect(command.read({ page: unfollowed.page, args: { account: uid }, fetch: fetcher, actor: '42' })).rejects.toBeInstanceOf(FeedUnavailableError)
    await expect(command.read({ page: another.page, args: { account: uid }, fetch: fetcher, actor: '42' })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { followed.close(); unfollowed.close(); another.close() }
  for (const flow of ['F2', 'F5'] as const) {
    const registered = openCliFeedDescriptors.find(source => source.sourceName === '穷游')?.commands[flow]
    if (!registered) throw new Error(`Missing registered Qyer ${flow}`)
    expect((await loadOpenCliCommand(registered)).args.some(arg => arg.name === 'account')).toBe(true)
  }
})
