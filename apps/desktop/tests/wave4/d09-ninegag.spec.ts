import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { nineGagFeedDescriptors } from '../../src/feed-sources/wave4/d09-ninegag.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const HOME = 'https://9gag.com/'
const PROFILE = 'https://9gag.com/u/artist'
const windows: JSDOM[] = []
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function command(flow: FeedFlow) {
  const selected = nineGagFeedDescriptors[0]?.commands[flow]
  if (selected?.driver !== 'local') throw new Error('Missing 9GAG command')
  return selected
}

function row(id: string, creator = 'artist') {
  return { id, url: `http://9gag.com/gag/${id}`, title: id, creationTs: 1_793_898_821, creator: { username: creator }, promoted: 0 }
}

interface Frame {
  readonly path: string
  readonly endpoint?: string
  readonly type?: string
  readonly actor?: string | null
  readonly rows?: readonly ReturnType<typeof row>[]
  readonly next?: readonly ReturnType<typeof row>[]
  readonly empty?: boolean
}

function session(frames: readonly Frame[], resource?: string) {
  let dom: JSDOM
  const queue = [...frames]
  const dispatch = vi.fn()
  const goto = vi.fn(async (url: string) => {
    const frame = queue.shift()
    if (!frame) throw new Error('Unexpected 9GAG navigation')
    const body = frame.empty ? '<p class="message">Sorry! No posts were found</p>' : ''
    dom = new JSDOM(`<div id="jsid-app">${body}</div>`, { url: new URL(frame.path, HOME).href, runScripts: 'outside-only' })
    windows.push(dom)
    const endpoint = frame.endpoint ?? ''
    const rows = frame.rows ?? []
    const postState = {
      currentApiInfo: { url: frame.endpoint, type: frame.type },
      postIdsByUrl: { [endpoint]: rows.map(value => value.id) },
      posts: Object.fromEntries(rows.map(value => [value.id, value])),
      nextCursors: { [endpoint]: frame.next ? 'after=abcd' : null },
    }
    const app = dom.window.document.querySelector('#jsid-app')
    if (!app) throw new Error('Missing 9GAG application')
    Reflect.set(app, '__vue_app__', {
      config: { globalProperties: {
        $pinia: { state: { value: { user: { isUserInitCompleted: true,
          userInfo: { user: { username: frame.actor === null ? null : 'reader', userId: frame.actor ?? '7' } },
        } } } },
        $store: {
          state: { post: postState },
          dispatch(action: string) {
            dispatch(action)
            if (!frame.next) throw new Error('Unexpected 9GAG continuation')
            postState.nextCursors[endpoint] = null
            for (const next of frame.next) {
              postState.postIdsByUrl[endpoint]?.push(next.id)
              postState.posts[next.id] = next
            }
          },
        },
      } },
    })
    return url
  })
  const page = feedPageFixture({
    goto,
    evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${fn.toString()})(...${JSON.stringify(args)})`),
  })
  return { page, goto, dispatch, args: { resource }, fetch: vi.fn<typeof fetch>() }
}

const root = { path: '/' }

describe('9GAG authorized collections', () => {
  it('requires the current provider account for every native collection', () => {
    const commands = nineGagFeedDescriptors[0]?.commands ?? {}
    expect(Object.keys(commands)).toEqual(['F1', 'F3', 'F4', 'F5'])
    expect(Object.values(commands).every(value => value.authentication === 'required' && value.authPage)).toBe(true)
  })

  it('reads the native personal Home, advances its own cursor, and retains order across overlap', async () => {
    const source = nineGagFeedDescriptors[0]
    const selected = command('F1')
    if (!source || !selected.authPage) throw new Error('Missing registered 9GAG account command')
    const context = session([root, root, { path: '/home', endpoint: '/feed-posts/type/home', type: 'home',
      rows: [row('aAbCd01')], next: [row('aAbCd01'), row('aAbCd02')] }, root])
    await context.page.goto(HOME)
    const accountKey = await feedPageActorKey(source.id, selected.authPage, context.page)
    if (!accountKey) throw new Error('Missing 9GAG account key')
    await expect(runFeedCommand(source, selected, context.page, 20, 8192, undefined,
      { signal: new AbortController().signal, timeoutMs: 2000, accountKey })).resolves.toMatchObject([
      { id: 'aAbCd01', url: 'https://9gag.com/gag/aAbCd01' }, { id: 'aAbCd02' },
    ])
    expect(context.goto.mock.calls).toEqual([[HOME], [HOME], ['https://9gag.com/home'], [HOME]])
    expect(context.dispatch.mock.calls).toEqual([['post/LOAD_POSTS']])
  })

  it('keeps a selected native section and its sort, and labels Trending separately', async () => {
    const selected = session([root, { path: '/interest/games/fresh', endpoint: '/interest-posts/interest/games/type/fresh', type: 'fresh',
      rows: [row('aAbCd01')] }, root], 'https://9gag.com/interest/games/fresh')
    await selected.page.goto(HOME)
    await expect(command('F3').read(selected)).resolves.toMatchObject([{ id: 'aAbCd01' }])
    const ranking = session([root, { path: '/trending', endpoint: '/group-posts/type/trending', type: 'trending',
      rows: [row('aAbCd02')] }, root])
    await ranking.page.goto(HOME)
    await expect(command('F4').read(ranking)).resolves.toMatchObject([{ id: 'aAbCd02', summary: 'Trending' }])
  })

  it('reads only posts attributed to the selected creator and rejects an account switch', async () => {
    const profile = { path: '/u/artist/posts', endpoint: '/user-posts/username/artist/type/posts', type: 'posts',
      rows: [row('aAbCd01'), row('aAbCd02', 'someone_else')] }
    const selected = session([root, profile, root], PROFILE)
    await selected.page.goto(HOME)
    await expect(command('F5').read(selected)).resolves.toMatchObject([{ id: 'aAbCd01' }])
    const switched = session([root, { ...profile, actor: '8' }], PROFILE)
    await switched.page.goto(HOME)
    await expect(command('F5').read(switched)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('accepts an explicitly empty provider list and fails on the wrong view or foreign input', async () => {
    const selected = session([root, { path: '/tag/cats/hot', endpoint: '/tag-posts/tag/cats/type/hot', type: 'hot', empty: true }, root],
      'https://9gag.com/tag/cats')
    await selected.page.goto(HOME)
    await expect(command('F3').read(selected)).resolves.toEqual([])
    const wrong = session([root, { path: '/home', endpoint: '/group-posts/type/fresh', type: 'fresh' }])
    await wrong.page.goto(HOME)
    await expect(command('F4').read(wrong)).rejects.toThrow('different list')
    const external = session([root], 'https://9gag.com.example.test/u/artist')
    await external.page.goto(HOME)
    await expect(command('F5').read(external)).rejects.toThrow('resource URL')
  })
})
