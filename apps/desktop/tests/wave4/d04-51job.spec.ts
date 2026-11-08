import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { jobs51Employer, jobs51PublicRecommendationsFeed, jobs51Recommendations, jobs51Subscriptions } from '../../src/feed-sources/wave4/d04-51job.ts'

const origin = 'https://we.51job.com'
const api = 'https://cupid.51job.com'
const recommendationPath = '/open/noauth/recommend/web'
const subscriptionPath = '/open/subscribe/search/get-subscribe-job'
const actor = { actor: '1024', personalized: true }
const job = {
  jobId: '174000003', jobName: 'Platform Engineer', jobHref: 'https://msearch.51job.com/jobs/shanghai/174000003.html?rc=ignored',
  companyName: 'Fixture company', jobAreaString: '上海', provideSalaryString: '1-2万', issueDate: '2026-11-05 09:30:00',
}
const item = {
  id: '174000003', title: 'Platform Engineer', url: 'https://msearch.51job.com/jobs/shanghai/174000003.html',
  summary: 'Fixture company · 上海 · 1-2万', publishedAt: '2026-11-05T01:30:00.000Z',
}

function captured(url: string, body: unknown, request?: Record<string, unknown>, responseStatus = 200) {
  return {
    url, method: request ? 'POST' : 'GET', captureComplete: true, responseStatus,
    responseBodyTruncated: false, responseContentType: 'application/json', responsePreview: JSON.stringify(body),
    ...(request && { requestBodyTruncated: false, requestBodyPreview: JSON.stringify(request) }),
  }
}

function browser(responses: unknown[], viewers: (typeof actor | null)[] = [actor, actor]) {
  return Object.assign({} as IPage, {
    goto: vi.fn().mockResolvedValue(undefined), evaluate: vi.fn().mockImplementation(async () => viewers.shift() ?? null),
    startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: vi.fn().mockResolvedValueOnce(responses)
      .mockResolvedValue([]),
    sleep: vi.fn().mockResolvedValue(undefined),
  })
}

describe('51job account collection', () => {
  it('reads the signed personalized recommendation request from My 51Job', async () => {
    if (jobs51Recommendations.driver !== 'local') throw new Error('Missing 51job recommendation reader')
    expect(jobs51Recommendations.authentication).toBe('required')
    expect(jobs51Recommendations.authStorage).toEqual({ origin, names: ['accountId', 'token'] })
    const result = { status: '1', resultbody: { jobList: { items: [job, job] } } }
    const url = api + recommendationPath + '?type=recommend&scene=main_rec&pageNum=1'
    const page = browser([captured(url.replace('main_rec', 'search'), {}), captured(url, result)])
    await expect(jobs51Recommendations.read({ page, args: {}, fetch })).resolves.toEqual([item])
    expect(page.startNetworkCapture).toHaveBeenCalledWith(recommendationPath)
    expect(page.goto).toHaveBeenCalledExactlyOnceWith(origin + '/pc/my/myjob')
    const disabled = browser([], [{ ...actor, personalized: false }])
    await expect(jobs51Recommendations.read({ page: disabled, args: {}, fetch })).rejects.toThrow('recommendations are disabled')
    expect(disabled.goto).not.toHaveBeenCalled()
  })

  it('reads the active native subscription and disregards other pages and origins', async () => {
    if (jobs51Subscriptions.driver !== 'local') throw new Error('Missing 51job subscription reader')
    const result = { status: 1, resultbody: { effect: 1, subscribeId: '222', baseJobListVO: { items: [job] } } }
    const first = { pageNum: 1, pageSize: 50 }
    const url = api + subscriptionPath
    const page = browser([
      captured('https://unsafe.test' + subscriptionPath, {}, first),
      captured(url, {}, { ...first, pageNum: 2 }),
      captured(url, result, first),
    ])
    await expect(jobs51Subscriptions.read({ page, args: {}, fetch })).resolves.toEqual([item])
    expect(page.goto).toHaveBeenCalledExactlyOnceWith(origin + '/m/subscribe')
    const inactive = browser([captured(url, { ...result, resultbody: { ...result.resultbody, effect: 0 } }, first)])
    await expect(jobs51Subscriptions.read({ page: inactive, args: {}, fetch })).resolves.toEqual([])
    const malformed = browser([captured(url, { ...result, resultbody: { ...result.resultbody, effect: 3 } }, first)])
    await expect(jobs51Subscriptions.read({ page: malformed, args: {}, fetch })).rejects.toThrow('Invalid 51job subscription')
  })

  it('fails when 51job rejects the saved session or the active account changes', async () => {
    if (jobs51Subscriptions.driver !== 'local') throw new Error('Missing 51job subscription reader')
    const url = api + subscriptionPath
    const first = { pageNum: 1, pageSize: 50 }
    const unauthorized = browser([captured(url, {}, first, 401)])
    await expect(jobs51Subscriptions.read({ page: unauthorized, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const switched = browser([captured(url, {}, first)], [actor, { ...actor, actor: '2048' }])
    await expect(jobs51Subscriptions.read({ page: switched, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads only actual openings published by the selected public employer', async () => {
    if (jobs51Employer.driver !== 'local') throw new Error('Missing 51job employer reader')
    expect(jobs51Employer.authentication).toBe('anonymous')
    const employer = 'https://mq.51job.com/i1005/co4546254/zhaopin/'
    const row = {
      ...job, jobHref: 'https://jobs.51job.com/maanshan-hsq/174000003.html?s=mq%7Ccojobs%7Cjoblist&req=discard',
      companyHref: 'https://jobs.51job.com/all/co4546254.html', issueDate: undefined,
    }
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined), wait: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValueOnce({ count: '1', rows: [row] }),
    })
    await expect(jobs51Employer.read({ page, args: { employer: employer.slice(0, -1) }, fetch })).resolves.toEqual([{
      id: item.id, title: item.title, summary: item.summary, url: 'https://jobs.51job.com/maanshan-hsq/174000003.html',
    }])
    expect(page.goto).toHaveBeenCalledWith(employer)
    page.evaluate.mockResolvedValueOnce({ count: '1', rows: [{ ...row, companyHref: row.companyHref.replace('4546254', '4546255') }] })
    await expect(jobs51Employer.read({ page, args: { employer }, fetch })).rejects.toThrow('Mismatched 51job employer opening')
    page.evaluate.mockResolvedValueOnce({ count: '1', rows: [{ ...row, jobHref: row.jobHref.replace('jobs.51job.com', 'outside.invalid') }] })
    await expect(jobs51Employer.read({ page, args: { employer }, fetch })).rejects.toThrow('Mismatched 51job employer opening')
    page.evaluate.mockResolvedValueOnce({ count: '0', rows: [] })
    await expect(jobs51Employer.read({ page, args: { employer }, fetch })).resolves.toEqual([])
  })
})

it('reads the publisher’s themed recommendations and rejects a nonmatching job link', async () => {
  const reader = jobs51PublicRecommendationsFeed.commands.F1
  if (reader?.driver !== 'local') throw new Error('Missing public 51job recommendation reader')
  const href = 'https://jobs.51job.com/shanghai/174000003.html?s=pchome_jobgroup_joblist'
  const row = { category: '神仙外企', employer: job.companyName, href, title: job.jobName,
    metadata: JSON.stringify({
      jobId: job.jobId, jobTitle: job.jobName, jobSource: '51job', policyType: '推荐', pageCode: 'pchome|jobgroup|joblist',
      jobArea: job.jobAreaString, jobSalary: job.provideSalaryString, jobTime: job.issueDate,
    }) }
  const page = Object.assign({} as IPage, {
    goto: vi.fn().mockResolvedValue(undefined), wait: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValueOnce([row, row]).mockResolvedValueOnce([{ ...row, href: href.replace(job.jobId, '174000004') }]),
  })
  await expect(reader.read({ page, args: {}, fetch })).resolves.toEqual([{
    ...item, url: 'https://jobs.51job.com/shanghai/174000003.html', summary: '神仙外企 · Fixture company · 上海 · 1-2万',
  }])
  expect(page.goto).toHaveBeenCalledExactlyOnceWith('https://www.51job.com/')
  await expect(reader.read({ page, args: {}, fetch })).rejects.toThrow('Invalid 51job recommended opening')
})
