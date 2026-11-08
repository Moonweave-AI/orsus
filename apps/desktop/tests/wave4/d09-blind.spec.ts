import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { blindFeed } from '../../src/feed-sources/wave4/d09-blind.ts'

const command = blindFeed.commands.F2
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Blind Following reader')
const followedCommand = command
const probe = command.authPage
const forYouCommand = blindFeed.commands.F1
if (forYouCommand?.driver !== 'local' || forYouCommand.authPage !== probe) throw new Error('Expected the Blind For You reader')
const selected = `${blindFeed.origin}/channels/dallas`
const forYou = `${blindFeed.origin}/?sort=relevant`
const post = `${blindFeed.origin}/post/a-public-post-0tx3l26x`

function fixture({ followed = true, signedIn = true, changed = false, sort = 'relevant', empty = false } = {}) {
  const dom = new JSDOM('', { url: probe.url, runScripts: 'outside-only' })
  const signedActor = (id: string | null) => {
    dom.window.document.body.innerHTML = '<main></main>'
    const main = dom.window.document.querySelector('main')!
    Object.defineProperty(main, '__reactFiber$fixture', { value: {
      return: { memoizedProps: { client: { getQueryData: (key: string[]) =>
        key[0] === 'current-user' ? { authenticated: id !== null, profile: { publisherProvidedId: id } } : undefined } } },
    } })
  }
  const documents = [
    ['$', '$La1', null, { boardId: 380977, isLoggedIn: signedIn }],
    ['$', '$La4', null, { gaArticleLocation: 'Indiv.-topic-list', channelId: '380977', feedBoardId: '99527',
      initialData: { articleList: [
        { alias: '0tx3l26x', title: 'A real update', content: 'Visible excerpt.', articleType: 'post', restrictionScope: null,
          boardId: 380977, channelId: 99527, channelDetails: { url: '/channels/dallas', boardType: 'topic', isAvailableWebTopic: true },
          channel: { isMemberFollow: followed } },
        { alias: '9tx3l26x', title: 'Company-only content', content: 'Private excerpt', articleType: 'post', restrictionScope: 'company',
          boardId: 380977, channelId: 99527, channelDetails: { url: '/channels/dallas', boardType: 'topic', isAvailableWebTopic: true },
          channel: { isMemberFollow: followed } },
      ] } }],
  ]
  const home = ['$', '$La4', null, { gaArticleLocation: 'Timeline-list', feedType: 'home', isLoggedIn: signedIn, orderBy: sort,
    initialData: { articleList: empty ? [] : [
      { alias: '0tx3l26x', title: 'A real update', content: 'Visible excerpt.', articleType: 'post', restrictionScope: null },
      { alias: '9tx3l26x', title: 'Company-only content', content: 'Private excerpt', articleType: 'post', restrictionScope: 'company' },
      { alias: '8tx3l26x', title: 'Paid promotion', content: 'Promoted excerpt', articleType: 'post', restrictionScope: null, isPromotedPost: true },
    ] } }]
  signedActor('provider-actor-one')
  const methods = {
    goto: async (url: string) => {
      dom.reconfigure({ url })
      signedActor(changed && (url === selected || url === forYou) ? 'provider-actor-two' : 'provider-actor-one')
      if (url !== selected && url !== forYou) return
      const link = dom.window.document.createElement('link')
      link.rel = 'canonical'
      link.href = url === forYou ? blindFeed.origin : selected
      dom.window.document.head.replaceChildren(link)
      const script = dom.window.document.createElement('script')
      script.textContent = `self.__next_f.push(${JSON.stringify([1, `a:[${JSON.stringify(url === forYou ? [home] : documents)}]\n`])})`
      dom.window.document.body.append(script)
      dom.window.document.querySelector('main')?.insertAdjacentHTML('beforeend',
        '<a href="/post/a-public-post-0tx3l26x">A real update</a><a href="/post/a-private-post-9tx3l26x">Private post</a><a href="/post/a-promoted-post-8tx3l26x">Promoted post</a>')
    },
    evaluate: (fn: (...args: unknown[]) => unknown, ...args: unknown[]): unknown =>
      dom.window.eval(`(${String(fn)})(...${JSON.stringify(args)})`),
  }
  const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
  return { page, signedActor, close: () => { dom.window.close() } }
}

async function collect(options?: Parameters<typeof fixture>[0], target?: typeof forYouCommand) {
  const { page, close } = fixture(options)
  try {
    const accountKey = await feedPageActorKey(blindFeed.id, probe, page)
    if (!accountKey) throw new Error('Expected a bound Blind actor')
    return await runFeedCommand(blindFeed, target ?? followedCommand, page, 10, 65_536, target ? undefined : selected, {
      signal: new AbortController().signal, timeoutMs: 2500, accountKey,
    })
  } finally { close() }
}

it('reads the signed-in account’s followed topic and excludes restricted posts', async () => {
  await expect(collect()).resolves.toEqual([{ id: '0tx3l26x', title: 'A real update', url: post, summary: 'Visible excerpt.' }])
})

it('reads the current Blind account’s native For You timeline and preserves an empty page', async () => {
  await expect(collect({}, forYouCommand)).resolves.toEqual([{ id: '0tx3l26x', title: 'A real update', url: post, summary: 'Visible excerpt.' }])
  await expect(collect({ empty: true }, forYouCommand)).resolves.toEqual([])
})

it('rejects Blind’s guest Popular fallback, another sort, and a different account for For You', async () => {
  await expect(collect({ signedIn: false, sort: 'pop' }, forYouCommand)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(collect({ sort: 'id' }, forYouCommand)).rejects.toThrow('Missing signed-in Blind For You timeline')
  await expect(collect({ changed: true }, forYouCommand)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('rejects guest defaults, unfollowed topics, and a different account after navigation', async () => {
  await expect(collect({ signedIn: false })).rejects.toThrow('Missing signed-in Blind topic page')
  await expect(collect({ followed: false })).rejects.toThrow('not followed')
  await expect(collect({ changed: true })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const { page, close, signedActor } = fixture()
  try {
    signedActor(null)
    await expect(feedPageActorKey(blindFeed.id, probe, page)).resolves.toBeNull()
  } finally { close() }
})
