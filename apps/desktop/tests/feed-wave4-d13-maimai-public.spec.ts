import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { maimaiPublicDetailFeeds } from '../src/feed-sources/wave4/d13-maimai-public.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://maimai.cn'
const articleId = '1929223675'
const articleKey = 'YhdIjlkXLT_9QQimJoVllg'
const articleUrl = `${origin}/article/detail?efid=${articleKey}&fid=${articleId}`
const jobId = '--3VAPfiLHFmYYvmBQ_Tlw'
const jobUrl = `${origin}/n/job/geo/${jobId}`

function fixture(html: string) {
  const dom = new JSDOM(html, { url: origin, runScripts: 'outside-only' })
  const page = feedPageFixture({
    goto: (url: string) => { dom.reconfigure({ url }) },
    evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) => {
      dom.window.Reflect.set(dom.window, 'fixtureArgs', args)
      return dom.window.eval(`(${fn.toString()})(...fixtureArgs)`)
    },
  })
  return { dom, page }
}

it('checks both publisher article identities and reads only its body', async () => {
  const source = maimaiPublicDetailFeeds.find(feed => feed.sourceName === '脉脉职场动态')!
  const markup = (efid: string, del = 0) => `<script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
    page: '/article/detail',
    props: { pageProps: { data: { feed: { id: Number(articleId), efid, del, main: { title: '热招', text: '本帖正文' } } } } },
  })}</script>`
  const expected = fixture(markup(articleKey))
  const mismatch = fixture(markup('unrelatedPublicKey'))
  const removed = fixture(markup(articleKey, 1))
  try {
    const reader = source.detail!.command
    await expect(runFeedCommand(source, reader, expected.page, 1, 10_000, `${articleUrl}&from=single_feed`)).resolves.toEqual([
      { id: articleId, title: '热招', url: articleUrl, content: { format: 'text', text: '本帖正文' } },
    ])
    await expect(runFeedCommand(source, reader, mismatch.page, 1, 10_000, articleUrl)).rejects.toThrow('requested public article')
    await expect(runFeedCommand(source, reader, removed.page, 1, 10_000, articleUrl)).rejects.toThrow('requested public article')
    await expect(runFeedCommand(source, reader, expected.page, 1, 10_000, `${articleUrl}&fid=100`)).rejects.toThrow('article address')
  } finally {
    for (const { dom } of [expected, mismatch, removed]) dom.window.close()
  }
})

it('reads the JobPosting whose structured URL and document canonical both match', async () => {
  const source = maimaiPublicDetailFeeds.find(feed => feed.sourceName === '脉脉招聘')!
  const markup = (postedUrl: string) => `<link rel="canonical" href="${jobUrl}">
    <script type="application/ld+json">{malformed</script>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', url: postedUrl, title: '工程师', description: '工作职责与任职要求',
    })}</script>`
  const expected = fixture(markup(jobUrl))
  const mismatch = fixture(markup(jobUrl + '-different'))
  try {
    const reader = source.detail!.command
    await expect(runFeedCommand(source, reader, expected.page, 1, 10_000, jobUrl)).resolves.toEqual([
      { id: jobId, title: '工程师', url: jobUrl, content: { format: 'text', text: '工作职责与任职要求' } },
    ])
    await expect(runFeedCommand(source, reader, mismatch.page, 1, 10_000, jobUrl)).rejects.toThrow('requested public job')
  } finally {
    for (const { dom } of [expected, mismatch]) dom.window.close()
  }
})

it('retains openings from the official event hot section and opens their exact detail', async () => {
  const source = openCliFeedDescriptors.find(feed => feed.sourceName === '脉脉招聘')!
  const id = 'hWDWS15P7Yu89DW8nSZV4Q'
  const jid = 9510253
  const title = 'AI Agent算法专家'
  const url = `${origin}/jobs/job_detail?ejid=${id}`
  const job = { ejid: id, jid, title, target: url, sub_title: '60k-90k·16薪', tags: ['北京'] }
  const markup = (target: string) => `<script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
    page: '/mobile/company/ai-talent-festival', props: { pageProps: {
      pageTitle: 'AI人才节', pageStatus: 'success', initialTabIndex: 0,
      worthCompany: { result: 'ok', page: 0, data: [{ name: '快手', jobs: [{ ...job, target }, job] }] },
      schoolJobs: { result: 'ok', page: 0, data: [{ ...job, title: 'Different tab' }] },
    } },
  })}</script>`
  const details = (ejid: string) => `<script>share_data = JSON.parse(${JSON.stringify(JSON.stringify({
    data: { result: 'ok', jid, job: { id: jid, ejid, position: title, description: '工作职责与任职要求' } },
  }))});</script>`
  const event = fixture(markup(url))
  const wrongEvent = fixture(markup(url.replace(id, 'differentPublicID')))
  const exact = fixture(details(id))
  const mismatch = fixture(details('differentPublicID'))
  try {
    const hot = source.commands.F4!
    await expect(runFeedCommand(source, hot, event.page, 10, 10_000)).resolves.toEqual([
      { id, title, url, summary: '快手 · 60k-90k·16薪 · 北京' },
    ])
    await expect(runFeedCommand(source, hot, wrongEvent.page, 10, 10_000)).rejects.toThrow('hot openings')
    const detail = source.detail!.command
    await expect(runFeedCommand(source, detail, exact.page, 1, 10_000, url)).resolves.toEqual([
      { id, title, url, content: { format: 'text', text: '工作职责与任职要求' } },
    ])
    await expect(runFeedCommand(source, detail, mismatch.page, 1, 10_000, url)).rejects.toThrow('requested public job')
  } finally {
    for (const { dom } of [event, wrongEvent, exact, mismatch]) dom.window.close()
  }
})
