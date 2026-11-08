import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const source = openCliFeedDescriptors.find(value => value.sourceName === 'Levels.fyi')!
const origin = 'https://www.levels.fyi'
const companyUrl = `${origin}/jobs/company/google`
const topic = '7l0YJw/layoffs'
const topicUrl = `${origin}/community/c/${topic}`
const detailUrl = `${origin}/community/thread/tt3Rmx/test-thread`
const community = { id: 5422, name: 'Layoffs', alias: 'layoffs', hash: '7l0YJw', isPrivate: false }
const thread = {
  hash: 'tt3Rmx', alias: 'test-thread', title: 'Test thread', hidden: false, status: 'published',
  community, body: '<p>Publisher body</p>', createdAt: '2026-11-05T18:59:56.283Z',
}

function state(page: string, query: object, pageProps: object) {
  return JSON.stringify({ page, query, props: { pageProps } })
}

function fixture(pages: Readonly<Record<string, string>>) {
  const navigations: string[] = []
  let location = new URL(origin)
  const page = feedPageFixture({
    goto(address: string) {
      navigations.push(address)
      location = new URL(address)
    },
    evaluate(program: (...args: never[]) => unknown, ...args: unknown[]) {
      const result: unknown = runInNewContext(`(${program.toString()})(...args)`, {
        args, location, URL, document: { getElementById: () => ({ textContent: pages[location.href] }) },
        __name: (value: unknown) => value,
      })
      return result
    },
  })
  return { page, navigations }
}

it('reads only published public posts in the selected Levels.fyi community', async () => {
  const topicState = state('/community/c/[hash]/[alias]', { hash: '7l0YJw', alias: 'layoffs' }, {
    initialCommunity: community, initialData: { page: 1, data: [thread, { ...thread, hash: 'hidden0', hidden: true },
      { ...thread, hash: 'private1', community: { ...community, isPrivate: true } },
      { ...thread, hash: 'unrelated1', community: { ...community, id: 42 } }, thread] },
  })
  const { page, navigations } = fixture({ [topicUrl]: topicState })
  await expect(runFeedCommand(source, source.commands.F3!, page, 20, 10_000, topic)).resolves.toEqual([{
    id: thread.hash, title: thread.title, url: detailUrl, summary: 'Layoffs', publishedAt: thread.createdAt,
    content: { text: thread.body, format: 'html' },
  }])
  expect(navigations).toEqual([topicUrl])
})

it('rejects a retained discussion when the publisher detail belongs to another thread or a private community', async () => {
  const detail = (value: object) => state('/community/thread/[hash]/[alias]', { hash: 'tt3Rmx', alias: 'test-thread' }, { initialThread: value })
  const read = (value: object) => runFeedCommand(source, source.detail!.command, fixture({ [detailUrl]: detail(value) }).page, 1,
    10_000, detailUrl)
  await expect(read(thread)).resolves.toMatchObject([{ id: thread.hash, content: { text: thread.body, format: 'html' } }])
  await expect(read({ ...thread, hash: 'wrong1' })).rejects.toThrow('requested public discussion')
  await expect(read({ ...thread, community: { ...community, isPrivate: true } })).rejects.toThrow('requested public discussion')
})

it('reads the company’s unfiltered job board and refuses a misidentified second page', async () => {
  const board = (page: number, companySlug = 'google') => state('/jobs/[...path]', { path: ['company', 'google'], ...(page === 2 && { page: '2' }) }, {
    initialFilters: { companySlugs: ['google'], offset: page === 2 ? 15 : 0, limitPerCompany: 15 },
    initialJobsData: { results: [{ companySlug, companyName: 'Google', jobs: Array.from({ length: 15 }, (_, i) => ({
      id: `jobid${page}${String(i).padStart(2, '0')}`, title: `Job ${page}.${i}`, postingDate: '2026-11-04T16:54:07.000Z',
    })) }] },
  })
  const secondPage = `${companyUrl}?page=2`
  const { page, navigations } = fixture({ [companyUrl]: board(1), [secondPage]: board(2) })
  const rows = await runFeedCommand(source, source.commands.F5!, page, 20, 10_000, 'google')
  expect(navigations).toEqual([companyUrl, secondPage])
  expect(rows).toHaveLength(20)
  expect(rows[15]).toMatchObject({ id: 'jobid200', title: 'Job 2.0', url: `${origin}/jobs?jobId=jobid200`, summary: 'Google' })
  const wrong = fixture({ [companyUrl]: board(1), [secondPage]: board(2, 'microsoft') })
  await expect(runFeedCommand(source, source.commands.F5!, wrong.page, 20, 10_000, 'google')).rejects.toThrow('selected company jobs')
})
