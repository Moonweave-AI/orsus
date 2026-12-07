import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { quoraFeedDescriptors } from '../../src/feed-sources/wave4/d09-quora.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const HOME = 'https://www.quora.com/'
const menu = '<nav role="menu"><a href="/profile/Reader">Reader</a><button>Log Out</button></nav>'
const following = '<nav><a href="/following">Following</a></nav>'
const windows: JSDOM[] = []
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function command(flow: FeedFlow) {
  const selected = quoraFeedDescriptors[0]?.commands[flow]
  if (selected?.driver !== 'local') throw new Error('Missing Quora command')
  return selected
}

interface Frame {
  readonly url?: string
  readonly html?: string
  readonly bootstrap?: Record<string, string>
  readonly captures?: readonly unknown[]
  readonly viewer?: number | null
}

function session(frames: readonly Frame[], resource?: string) {
  let dom: JSDOM
  let active: Frame
  let captureRead = false
  const queue = [...frames]
  const goto = vi.fn(async (url: string) => {
    const frame = queue.shift()
    if (!frame) throw new Error('Unexpected Quora navigation')
    active = frame
    captureRead = false
    const actor = frame.viewer === null ? '' : `<script>window.ansFrontendGlobals={"viewerMemberUid": ${frame.viewer ?? 7}};</script>`
    dom = new JSDOM(actor + (frame.html ?? ''), { url: frame.url ?? url, runScripts: 'outside-only' })
    Reflect.set(dom.window, 'scrollTo', () => {})
    Reflect.set(dom.window, 'setTimeout', (callback: () => void) => { queueMicrotask(callback); return 0 })
    Reflect.set(dom.window.Element.prototype, 'scrollIntoView', () => {})
    Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
      get(this: HTMLElement) { return this.textContent ?? '' },
    })
    if (frame.bootstrap) Reflect.set(dom.window, 'ansFrontendGlobals', {
      data: { inlineQueryResults: { results: frame.bootstrap } },
    })
    windows.push(dom)
  })
  const startNetworkCapture = vi.fn(async () => true)
  const page = feedPageFixture({
    goto, startNetworkCapture,
    readNetworkCapture: async () => {
      if (captureRead) return []
      captureRead = true
      return active.captures ?? []
    },
    sleep: async () => {},
    evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${fn.toString()})(...${JSON.stringify(args)})`),
  })
  return { page, goto, startNetworkCapture, args: { resource }, fetch: vi.fn<typeof fetch>() }
}

const heading = (text: string) => JSON.stringify({ sections: [{ spans: [{ text }] }] })
const nativeCard = (topic: string) => `<main><div><a href="/${topic}">Question ${topic}</a>
  <a href="/${topic}/answer/Example-Author">Permalink</a><button aria-label="Upvote">1</button>
  <div class="spacing_log_answer_content">Answer preview</div></div></main>`

function answer(id: number, slug: string) {
  return { node: { aid: id, logUrl: `/${slug}/answer/Example-Author/log`, question: { title: heading(slug) } } }
}

function authorList(tab: 'answers' | 'questions', edges: readonly unknown[], next?: string) {
  const key = tab === 'answers' ? 'recentPublicAndPinnedAnswersConnection' : 'recentPublicQuestionsConnection'
  return { data: { user: { uid: 48, [key]: { edges, pageInfo: { hasNextPage: Boolean(next), endCursor: next ?? '' } } } } }
}

function capture(tab: 'answers' | 'questions', after: string | null, data: unknown, multipart = false, uid = 48) {
  const queryName = tab === 'answers' ? 'UserProfileAnswersMostRecent_RecentAnswers_Query' : 'UserProfileQuestionsList_Questions_Query'
  return {
    url: `${HOME}graphql/gql_para_POST?q=${queryName}`, method: 'POST', captureComplete: true, requestBodyTruncated: false,
    requestBodyPreview: JSON.stringify({ queryName, variables: { uid, after, answerFilterTid: null } }),
    responseStatus: 200, responseBodyTruncated: false,
    responseContentType: multipart ? 'multipart/mixed; boundary="qgqlmpb"' : 'application/json',
    responsePreview: multipart ? `--qgqlmpb\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}\r\n--qgqlmpb--\r\n`
      : JSON.stringify(data),
  }
}

describe('Quora authorized collections', () => {
  it('requires the current provider account for every native collection', () => {
    const commands = quoraFeedDescriptors[0]?.commands ?? {}
    expect(Object.keys(commands)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5'])
    expect(Object.values(commands).every(value => value.authentication === 'required' && value.authPage)).toBe(true)
  })

  it('separates the personal Home and the actual Following navigation', async () => {
    const home = session([{ html: menu }, { html: nativeCard('Home-Question') }, { html: menu }])
    await home.page.goto(HOME)
    await expect(command('F1').read(home)).resolves.toMatchObject([{ url: `${HOME}Home-Question/answer/Example-Author` }])
    const follow = session([{ html: menu + following }, { html: nativeCard('Following-Question') }, { html: menu }])
    await follow.page.goto(HOME)
    await expect(command('F2').read(follow)).resolves.toMatchObject([{ url: `${HOME}Following-Question/answer/Example-Author` }])
    expect(follow.goto.mock.calls).toContainEqual([`${HOME}following`])
    const noFollowing = session([{ html: menu }])
    await noFollowing.page.goto(HOME)
    await expect(command('F2').read(noFollowing)).rejects.toThrow('Following view is unavailable')
  })

  it('reads the exact selected topic and refuses a challenge or redirected topic', async () => {
    const target = `${HOME}topic/Cats`
    const topic = session([{ html: menu }, { html: nativeCard('Cat-Question') }, { html: menu }], target)
    await topic.page.goto(HOME)
    await expect(command('F3').read(topic)).resolves.toMatchObject([{ url: `${HOME}Cat-Question/answer/Example-Author` }])
    const redirected = session([{ html: menu }, { url: `${HOME}topic/Dogs`, html: nativeCard('Dog-Question') }], target)
    await redirected.page.goto(HOME)
    await expect(command('F3').read(redirected)).rejects.toThrow('different list')
    const challenge = session([{ html: menu }, { html: '<main>Security verification</main>', viewer: null }], target)
    await challenge.page.goto(HOME)
    await expect(command('F3').read(challenge)).rejects.toThrow('account identity is unavailable')
  })

  it('retains the selected Space post preview under its original identity', async () => {
    const space = 'https://my-space.quora.com/'
    const html = nativeCard('Space-Post')
      .replace('<a href="/Space-Post/answer/Example-Author">Permalink</a>', '')
      .replace('Answer preview', 'Visible Space excerpt')
    const selected = session([{ html: menu }, { html }, { html: menu }], space)
    await selected.page.goto(HOME)
    await expect(command('F3').read(selected)).resolves.toEqual([
      { id: space + 'Space-Post', title: 'Question Space-Post', url: space + 'Space-Post', summary: 'Visible Space excerpt' },
    ])
    for (const suppression of ['hidden', 'style="filter: blur(8px)"']) {
      const hidden = session([{ html: menu }, { html: html.replace('class="spacing_log_answer_content"', `class="spacing_log_answer_content" ${suppression}`) }, { html: menu }], space)
      await hidden.page.goto(HOME)
      await expect(command('F3').read(hidden)).resolves.toEqual([
        { id: space + 'Space-Post', title: 'Question Space-Post', url: space + 'Space-Post' },
      ])
    }
  })

  it('uses the selected Space’s explicit Top Posts ranking and rejects a latest feed', async () => {
    const space = 'https://my-space.quora.com/'
    const selected = session([{ html: menu }, { html: '<a href="/top_posts">Top Posts</a>' }, {
      html: nativeCard('Ranked-Post').replace('<a href="/Ranked-Post/answer/Example-Author">Permalink</a>', ''),
    }, { html: menu }], space)
    await selected.page.goto(HOME)
    await expect(command('F4').read(selected)).resolves.toMatchObject([
      { url: space + 'Ranked-Post', summary: 'Space Top Posts' },
    ])
    const noRank = session([{ html: menu }, { html: '<a href="/latest">Latest</a>' }], space)
    await noRank.page.goto(HOME)
    await expect(command('F4').read(noRank)).rejects.toThrow('Top Posts is unavailable')
  })

  it('uses an exact native author connection and advances to the captured next page', async () => {
    const data = authorList('answers', [answer(101, 'First-Question')], '19')
    const questions = authorList('questions', [{ node: { qid: 18, url: '/Question-Owned', title: heading('Authored question') } }])
    const selected = session([{ html: menu }, {
      bootstrap: { a: JSON.stringify(data) },
      captures: [capture('answers', '19', authorList('answers', [answer(101, 'First-Question'), answer(102, 'Second-Question')]), true)],
    }, { captures: [capture('questions', null, questions)] }, { html: menu }], `${HOME}profile/Example-Author`)
    await selected.page.goto(HOME)
    await expect(command('F5').read(selected)).resolves.toMatchObject([
      { id: 'answer:101', url: `${HOME}First-Question/answer/Example-Author` },
      { id: 'answer:102' }, { id: 'question:18' },
    ])
    expect(selected.startNetworkCapture.mock.calls).toEqual([['/graphql/gql_para_POST'], ['/graphql/gql_para_POST']])
  })

  it('rejects signed-out state and author responses carrying a different UID', async () => {
    const signedOut = session([{ viewer: 0 }])
    await signedOut.page.goto(HOME)
    await expect(command('F1').read(signedOut)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const invalid = session([{ html: menu }, {
      captures: [capture('answers', null, authorList('answers', [answer(101, 'First-Question')]), false, 49)],
    }], `${HOME}profile/Example-Author`)
    await invalid.page.goto(HOME)
    await expect(command('F5').read(invalid)).rejects.toThrow('different author')
    const switched = session([{ viewer: 7 }, { html: nativeCard('Home-Question'), viewer: 8 }])
    await switched.page.goto(HOME)
    await expect(command('F1').read(switched)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Quora native question operations', () => {
  const bootstrap = `<script>window.ansFrontendGlobals = {"formkey":"aa11bb22","revision":"0123456789abcd",
    "broadcastId":"browser:session","windowId":"web-1","pageCreationTime":1793963068000,"isCanaryRevision":false}</script>`
  const selected = (kind: 'search' | 'detail') => {
    const command = quoraFeedDescriptors[0]?.[kind]?.command
    if (command?.driver !== 'local') throw new Error('Missing Quora native command')
    return command
  }
  const question = { qid: 42, id: 'relay-question-42', title: heading('How does search work?'), url: '/How-does-search-work' }
  const node = (value: object) => ({ node: { question: value } })
  const response = (data: object) => Response.json({ data })
  const multipart = (...parts: readonly object[]) => new Response(parts.map(part =>
    `--qgqlmpb\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(part)}\r\n`).join('') + '--qgqlmpb--\r\n', {
    headers: { 'content-type': 'multipart/mixed; boundary=qgqlmpb' },
  })

  it('reads native Questions search in relevance order with streamed edges and an exact empty result', async () => {
    const search = selected('search')
    const view = session([{ html: bootstrap }, {}, { html: bootstrap }, {}])
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(multipart({ data: { searchConnection: { edges: [node(question)] } } }, {
        path: ['searchConnection', 'edges', 1], data: node({ ...question, qid: 43, url: '/How-do-results-rank' }),
      }))
      .mockResolvedValueOnce(response({ searchConnection: { edges: [] } }))
    await view.goto(HOME)
    const read = () => search.read({ ...view, args: { query: 'editor’s query & filter' }, sessionFetch })
    await expect(read()).resolves.toEqual([
      { id: 'question:42', title: 'How does search work?', url: `${HOME}How-does-search-work` },
      { id: 'question:43', title: 'How does search work?', url: `${HOME}How-do-results-rank` },
    ])
    const [target, request] = sessionFetch.mock.calls[0]!
    expect(new Request(target).url).toBe(`${HOME}graphql/gql_para_POST?q=SearchResultsListQuery`)
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('quora-formkey')).toBe('aa11bb22')
    expect(await new Request(target, request).json()).toMatchObject({
      queryName: 'SearchResultsListQuery', variables: { query: 'editor’s query & filter', resultType: 'question', sortOrder: 'relevance' },
    })
    await view.goto(HOME)
    await expect(read()).resolves.toEqual([])
  })

  it('returns the exact selected answer and keeps a thread preview at summary coverage', async () => {
    const detail = selected('detail')
    const view = session([{ html: bootstrap }, {}, { html: bootstrap }, {}, { html: bootstrap }, {}])
    const answerUrl = `${HOME}How-does-search-work/answer/Example-Author`
    const answers = { node: { answers: { edges: [{ node: { answer: {
      aid: 601, permaUrl: answerUrl, content: heading('The original answer.'), isDeleted: false,
    } } }, { node: { answer: { aid: 602, permaUrl: `${HOME}Different-Question/answer/Example-Author`,
      content: heading('Unrelated text.'), isDeleted: false } } }] } } }
    const sessionFetch = vi.fn<typeof fetch>(async input => new URL(new Request(input).url).searchParams.get('q') === 'QuestionPageLoadablePreviewQuery'
      ? response({ question }) : response(answers))
    const read = async (resource: string) => {
      await view.goto(HOME)
      return detail.read({ ...view, args: { resource }, sessionFetch })
    }
    await expect(read(answerUrl)).resolves.toEqual([{
      id: 'answer:601', title: 'How does search work?', url: answerUrl, content: { text: 'The original answer.', format: 'text' },
    }])
    await expect(read(`${HOME}How-does-search-work`)).resolves.toEqual([{
      id: 'question:42', title: 'How does search work?', url: `${HOME}How-does-search-work`,
      summary: 'How does search work?\n\nThe original answer.',
    }])
    await expect(read(`${HOME}How-does-search-work/answer/Unknown-Author`)).resolves.toEqual([])
  })

  it('rejects an account change, an unavailable connection, and a redirected question', async () => {
    const search = selected('search')
    const changed = session([{ html: bootstrap }, { viewer: 8 }])
    await changed.goto(HOME)
    await expect(search.read({ ...changed, args: { query: 'query' },
      sessionFetch: async () => response({ searchConnection: { edges: [] } }),
    })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const view = session([{ html: bootstrap }])
    await view.goto(HOME)
    await expect(search.read({ ...view, args: { query: 'query' },
      sessionFetch: async () => response({ unrelated: [] }),
    })).rejects.toThrow('Quora result edges')
    await expect(selected('detail').read({ ...view, args: { resource: `${HOME}Unrelated-Question` },
      sessionFetch: async () => response({ question }),
    })).rejects.toThrow('different question')
  })
})
