/** Selected recruitment profiles, native query scope and exact public job details. */
import { expect, it, vi } from 'vitest'
import { chineseJobDetail, chineseJobInputs, chineseJobRoutes, chineseJobSearch } from '../src/routes/china-jobs.ts'

const zhaopinId = 'CCL1501502560J40896662914'
const zhaopinCompany = 'CZL1501502560'
const zhaopinUrl = `https://www.zhaopin.com/jobdetail/${zhaopinId}.htm`
const zhaopinRow = {
  number: zhaopinId, name: '软件工程师', companyNumber: zhaopinCompany,
  companyName: '海岬科技', positionURL: zhaopinUrl, publishTime: '2026-11-06 18:46:19',
}
const stateHtml = (value: unknown) => `<script>__INITIAL_STATE__=${JSON.stringify(value)}</script>`
const liepinUrl = 'https://www.liepin.com/job/1986509173.shtml'
const liepinCompany = 'https://www.liepin.com/company/2174886/'
const liepinOrg = (url: string) => `<script type="application/ld+json">{"@type":"Organization","url":"${url}"}</script>`

it('opens the selected Zhaopin employer jobs tab and rejects rows from another employer', async () => {
  const adapter = chineseJobInputs.find(([name]) => name === '智联招聘')![1]
  const target = adapter.resolve(`https://www.zhaopin.com/companydetail/${zhaopinCompany}.htm`, 'F5')!
  expect(target.href).toBe(`https://www.zhaopin.com/companydetail/jobs-${zhaopinCompany}/`)
  expect(adapter.resolve('https://notzhaopin.test/companydetail/CZ120160390.htm', 'F5')).toBeUndefined()
  const state = {
    companyCode: zhaopinCompany, companyDetail: { companyBase: { companyNumber: zhaopinCompany } },
    activeTabIndex: 1, onlinePositionsPage: 1, onlinePositions: [
      { ...zhaopinRow, positionURL: `http://jobs.zhaopin.com/${zhaopinId}.htm` },
    ],
  }
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    expect(requestUrl(input)).toBe(target.href)
    return new Response(stateHtml(state))
  })
  await expect(adapter.readFixed!(target, fetcher)).resolves.toMatchObject([
    { id: zhaopinId, title: '软件工程师', url: zhaopinUrl, publishedAt: '2026-11-06T10:46:19.000Z' },
  ])
  expect(fetcher).toHaveBeenCalledOnce()
  await expect(adapter.readFixed!(target, async () => new Response(stateHtml({
    ...state, onlinePositions: [{ ...zhaopinRow, companyNumber: 'CZ120160390' }],
  })))).rejects.toThrow('another employer')
  await expect(adapter.readFixed!(target, async () => new Response(stateHtml({
    ...state, activeTabIndex: 0, onlinePositions: [],
  })))).rejects.toThrow('Invalid Zhaopin employer job list')
})

it('uses the exact Zhaopin keyword and never treats a hidden guest description as full text', () => {
  const route = chineseJobSearch.find(value => value.sourceName === '智联招聘')!
  const search = { pageMode: 'search', queryParams: { kw: '软件' }, listLoadError: false, positionList: [zhaopinRow] }
  expect(route.resolve('软件').searchParams.get('kw')).toBe('软件')
  expect(route.parse(stateHtml(search), '软件')).toMatchObject([{ id: zhaopinId }])
  expect(() => route.parse(stateHtml(search), '前台')).toThrow('Invalid Zhaopin job search')
  expect(route.parse(stateHtml({ ...search, positionList: [] }), '软件')).toEqual([])

  const detail = chineseJobDetail.find(value => value.sourceName === '智联招聘')!
  const item = { id: zhaopinId, title: '软件工程师', url: zhaopinUrl }
  const page = (id: string) => stateHtml({
    jobNumber: id, jobDetail: { detailedPosition: { number: id }, guestJobDescClamp: { visibleLines: 8 } },
  })
    + '<div class="describtion-card__detail-content describtion-card__detail-content--guest-clamp">'
    + '工作职责<br>维护公共交通系统。<br>跟进维修。<br>制定运维计划。<br>仅登录用户可见的后续描述。</div><div class="job-detail-login-gate"></div>'
  expect(detail.coverage).toBe('summary')
  expect(detail.parse(page(zhaopinId), item)).toEqual({
    format: 'text', text: '工作职责\n维护公共交通系统。\n跟进维修。\n制定运维计划。', truncated: true,
  })
  expect(detail.parse(page('CC120160390J40855083616'), item)).toBeUndefined()
})

it('checks the Liepin employer profile and reads only its primary jobs list', async () => {
  const adapter = chineseJobInputs.find(([name]) => name === '猎聘')![1]
  const target = adapter.resolve(liepinCompany, 'F5')!
  expect(target.href).toBe('https://www.liepin.com/company-jobs/2174886/')
  const tab = `<div class="company-header-content-tab"><a class="active" href="${target.href}">职位(1)</a></div>`
  const link = (url: string, title: string) => `<li><a data-nick="job-detail-job-info" href="${url}"><div class="job-title-box">
    <div class="ellipsis-1">${title}</div></div></a></li>`
  const page = (employer: string, job = liepinUrl) => `${liepinOrg(employer)}${tab}
    <ul>${link('https://www.liepin.com/job/1986509174.shtml', '其他公司推荐')}</ul>
    <section class="content-left-section"><div class="left-list-box"><ul data-info="{}">${link(job, '软件工程师')}</ul></div></section>`
  await expect(adapter.readFixed!(target, async () => new Response(page(liepinCompany)))).resolves.toEqual([
    { id: '1986509173', title: '软件工程师', url: liepinUrl },
  ])
  await expect(adapter.readFixed!(target, async () => new Response(page(liepinCompany, 'https://www.liepin.com/lptjob/86597959?track=1'))))
    .resolves.toEqual([{ id: 'parttime:86597959', title: '软件工程师', url: 'https://www.liepin.com/lptjob/86597959' }])
  await expect(adapter.readFixed!(target, async () => new Response(page('https://www.liepin.com/company/6429309/'))))
    .rejects.toThrow('Invalid Liepin employer job list')
  await expect(adapter.readFixed!(target, async () => new Response(page(liepinCompany, 'https://outside.invalid/job/1986509173.shtml'))))
    .rejects.toThrow('Invalid Liepin employer posting')
})

it('reads the exact public Liepin posting description', () => {
  const route = chineseJobDetail.find(value => value.sourceName === '猎聘')!
  const item = { id: '1986509173', title: '软件工程师', url: liepinUrl }
  const page = (url: string) => `<script type="application/ld+json">{"@type":"JobPosting","url":"${url}"}</script>
    <dl><dd data-selector="job-intro-content">维护公共交通系统。</dd></dl>`
  expect(route.parse(page(liepinUrl), item)).toEqual({ format: 'text', text: '维护公共交通系统。' })
  expect(route.parse(page('https://www.liepin.com/job/1986509174.shtml'), item)).toBeUndefined()
  expect(route.resolve({ ...item, id: '1986509174' }, 'F5')).toBeUndefined()
  const headhunter = { ...item, id: 'headhunter:80469287', url: 'https://www.liepin.com/a/80469287.shtml' }
  expect(route.parse(page(headhunter.url), headhunter)).toEqual({ format: 'text', text: '维护公共交通系统。' })
  expect(route.resolve({ ...headhunter, id: '80469287' }, 'F5')).toBeUndefined()
})

it('preserves the BOSS hot tab groups and their posting order', () => {
  const route = chineseJobRoutes[0]!
  const row = (id: string, title: string) => `<li><a class="job-info" href="/job_detail/${id}.html">
    <div class="sub-li-info"><p class="name">${title}</p></div></a></li>`
  const page = (title: string) => `<link rel="canonical" href="https://www.zhipin.com/">
    <div class="hot-job-box"><div class="box-title">${title}</div><h3><span class="cur">销售</span><span>生产制造</span></h3>
      <ul class="cur">${row('c5764d5b', '销售主管')}${row('c5764d5c', '销售助理')}</ul><ul>${row('c5764d5d', '车间主任')}</ul>
    </div>`
  expect(route.parse!(page('热招职位'))).toEqual([
    { id: 'c5764d5b', title: '销售主管', url: 'https://www.zhipin.com/job_detail/c5764d5b.html', summary: '销售' },
    { id: 'c5764d5c', title: '销售助理', url: 'https://www.zhipin.com/job_detail/c5764d5c.html', summary: '销售' },
    { id: 'c5764d5d', title: '车间主任', url: 'https://www.zhipin.com/job_detail/c5764d5d.html', summary: '生产制造' },
  ])
  expect(() => route.parse!(page('最新职位'))).toThrow('Invalid BOSS hot job section')
  expect(() => route.parse!(page('热招职位').replace('<ul>', '<div>'))).toThrow('Invalid BOSS hot job section')
})

it('keeps only the primary Liepin IT hot openings in publisher order', () => {
  const route = chineseJobRoutes.find(value => value.sourceName === '猎聘')!
  const row = (id: string, title: string) => `<li><a data-nick="job-detail-job-info" href="https://www.liepin.com/job/${id}.shtml">
    <div class="job-title-box"><div class="ellipsis-1">${title}</div></div></a></li>`
  const page = `<link rel="canonical" href="https://www.liepin.com/it/">
    <div class="job-section"><section class="content-list-box"><div class="list-title">热招职位</div>
    <div class="left-list-box"><ul>${row('1986509173', '软件工程师')}${row('1986509174', '前端工程师')}</ul></div>
    </section><ul>${row('1986509175', '其他推荐')}</ul></div>`
  expect(route.parse!(page)).toMatchObject([{ id: '1986509173', summary: 'IT · 热招职位' }, { id: '1986509174' }])
  expect(() => route.parse!(page.replace('/it/', '/zhaopin/'))).toThrow('Invalid Liepin IT hot job section')
  expect(() => route.parse!(page.replace('热招职位', '最新职位'))).toThrow('Invalid Liepin IT hot job section')
})

it('keeps only active public jobs from the selected Maimai company and ignores the recommendation list', async () => {
  const adapter = chineseJobInputs.find(([name]) => name === '脉脉招聘')![1]
  const target = adapter.resolve('https://m.maimai.cn/brand/home/aA2Q8lMS', 'F5')!
  expect(target.href).toBe('https://m.maimai.cn/brand/home/aA2Q8lMS')
  expect(adapter.resolve('aA2Q8lMS', 'F5')?.href).toBe('https://m.maimai.cn/n/online/brand/home/aA2Q8lMS')
  const id = 'jAP92EHrh_oULmJ7Ny5iJw'
  const job = { cid: 10, ejid: id, position: '交通软件工程师', status: 1, deleted: 0, is_public: 1,
    share_url: `https://maimai.cn/job?ejid=${id}&src=app`, pub_time: '2026-11-06T18:00:00' }
  const read = (jobs: unknown[], webcid = 'aA2Q8lMS') => adapter.readFixed!(target, async () => new Response(
    '<div id="jobs"></div><script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({
      page: '/brand/home/[cid]', query: { cid: 'aA2Q8lMS' },
      props: { pageProps: { company: { cid: 10, webcid, name: '海岬科技' }, jobs,
        recJobList: [{ ...job, cid: 11 }] } },
    }) + '</script>',
  ))
  await expect(read([job, { ...job, status: 0 }, { ...job, is_public: 0 }])).resolves.toEqual([
    { id, title: job.position, url: `https://maimai.cn/n/job/geo/${id}`, summary: '海岬科技', publishedAt: '2026-11-06T10:00:00.000Z' },
  ])
  await expect(read([])).resolves.toEqual([])
  await expect(read([{ ...job, cid: 11 }])).rejects.toThrow('another employer')
  await expect(read([job], 'other-company')).rejects.toThrow('Invalid Maimai employer job list')
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
