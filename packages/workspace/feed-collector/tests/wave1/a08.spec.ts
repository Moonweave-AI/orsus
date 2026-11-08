import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a08.ts'

const line = publicRoutes.find(route => route.sourceName === 'LINE TODAY' && route.flow === 'F1')!
const headlines = publicRoutes.find(route => route.sourceName === 'Naver News' && route.flow === 'F1')!
const flash = publicRoutes.find(route => route.sourceName === 'Naver News' && route.flow === 'F5')!
const ranking = publicRoutes.find(route => route.sourceName === 'Naver News' && route.flow === 'F4')!
const tistory = publicRoutes.find(route => route.sourceName === 'Tistory')!
const popular = publicRoutes.find(route => route.sourceName === 'note.com' && route.flow === 'F4')!
const calls = publicRoutes.find(route => route.sourceName === '学术会议CFP' && route.flow === 'F4')!
const packages = publicRoutes.find(route => route.sourceName === '政府公开数据公告' && route.flow === 'F4')!
const jobs = publicRoutes.find(route => route.sourceName === 'Remote OK')!
const yc = publicRoutes.find(route => route.sourceName === 'Y Combinator Jobs')!
const groups = inputSources.get('Google Groups邮件列表')!

describe('wave 1 group a08', () => {
  it('parses LINE TODAY articles and drops incomplete rows', () => {
    const publishedAt = new Date(1_793_861_115_000).toISOString()
    expect(line.parse!(JSON.stringify({ items: [
      { contents: [{ id: 'a', title: ' Rec ', url: { hash: 'Ab1' } }, { id: 'bad' }] },
      { id: 'b', title: 'Flat', url: { url: 'https://today.line.me/tw/v3/article/Flat' }, publishTimeUnix: 1_793_861_115_000 },
      { id: 'c', title: '  ' },
    ] }))).toEqual([
      { id: 'a', title: 'Rec', url: 'https://today.line.me/tw/v3/article/Ab1' },
      { id: 'b', title: 'Flat', url: 'https://today.line.me/tw/v3/article/Flat', publishedAt },
    ])
    expect(() => line.parse!('[]')).toThrow('Invalid LINE TODAY feed')
    expect(() => line.parse!('nope')).toThrow('Invalid LINE TODAY feed')
  })

  it('parses Naver News home headlines and rankings and drops a blank title', () => {
    const headline = '<a href="https://n.news.naver.com/article/346/0000118433" class="cnf_news _cds_link">Hair</a><a href="https://n.news.naver.com/article/1/2" class="cnf_news "> </a>'
    const ranked = '<a href="https://n.news.naver.com/article/437/0000519253?ntype=RANKING" class="list_title nclicks">AI</a>'
    expect(headlines.parse!(headline)).toEqual([{ id: '346/0000118433', title: 'Hair', url: 'https://n.news.naver.com/article/346/0000118433' }])
    expect(ranking.parse!(ranked)).toEqual([{ id: '437/0000519253', title: 'AI', url: 'https://n.news.naver.com/article/437/0000519253' }])
    expect(() => headlines.parse!('<html></html>')).toThrow('Invalid Naver News front page')
    expect(() => ranking.parse!('<html></html>')).toThrow('Invalid Naver News ranking')
  })

  it('reads the all-section Naver News flash list in its declared encoding', async () => {
    const read = flash.read
    if (!read) throw new Error('Missing Naver News flash reader')
    const collect = (fetcher: typeof fetch) => read.collect(fetcher)
    const article = 'https://n.news.naver.com/mnews/article/660/0000120681?sid=001'
    const markup = Buffer.concat([
      Buffer.from(`<div class="list_body newsflash_body"><ul><li><dl><dt class="photo"><a href="${article}" class="nclicks(fls.list)">Photo</a></dt><dt><a href="${article}" class="nclicks(fls.list)">`),
      Buffer.from('bcd3bab8', 'hex'),
      Buffer.from(' &#034;Tax&#034;</a></dt></dl></li></ul></div>'),
    ])
    const headers = { 'content-type': 'text/html;charset=EUC-KR' }
    await expect(collect(async (url) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      expect(target).toBe('https://news.naver.com/main/list.naver?mode=LSD&mid=sec&sid1=001')
      return new Response(markup, { headers })
    })).resolves.toEqual([{ id: '660/0000120681', title: '속보 "Tax"', url: 'https://n.news.naver.com/article/660/0000120681' }])
    await expect(collect(async () => new Response('<html></html>', { headers }))).rejects.toThrow('Invalid Naver News flash list')
  })

  it('accepts only the selected Naver journalist and excludes the popular card', async () => {
    const selected = inputSources.get('Naver News')!
    const input = 'https://media.naver.com/journalist/001/79488'
    const resource = selected.resolve(input, 'F5')!
    expect(resource.href).toBe(input)
    expect(selected.resolve(`${input}?next=1`, 'F5')).toBeUndefined()
    expect(selected.resolve(input, 'F4')).toBeUndefined()
    const page = (canonical: string, office: string) => new Response(`<!doctype html><head><meta property="og:url" content="${canonical}"></head>
      <div class="journalist_article"><a class="best_news_link" href="https://n.news.naver.com/article/001/0016426198?type=journalists">Popular</a>
      <ul class="press_edit_news_list"><li class="press_edit_news_item">
      <a class="press_edit_news_link" href="https://n.news.naver.com/article/${office}/0016426984?type=journalists">
      <span class="press_edit_news_title">새 기사 &amp; 소식</span><b>1시간전</b></a></li></ul></div>`)
    const read = selected.readFixed!
    await expect(read(resource, async (url) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      expect(target).toBe(input)
      return page(input, '001')
    })).resolves.toEqual([{ id: '001/0016426984', title: '새 기사 & 소식', url: 'https://n.news.naver.com/article/001/0016426984' }])
    await expect(read(resource, async () => page(input.replace('001', '056'), '001'))).rejects.toThrow('different journalist')
    await expect(read(resource, async () => page(input, '056'))).rejects.toThrow('Invalid Naver News journalist article')
  })

  it('parses Tistory popular posts and note popular notes', () => {
    expect(tistory.parse!(JSON.stringify({ data: { contents: [
      { blogName: 'cressu', id: 342, title: ' Kitchen ', pcLink: 'https://cressu.tistory.com/entry/kitchen', publishedDate: '2026-11-01T08:10:25+09:00' },
      { blogName: 'cressu', id: 1, title: '' },
    ] } }))).toEqual([{ id: 'cressu:342', title: 'Kitchen', url: 'https://cressu.tistory.com/entry/kitchen', publishedAt: '2026-11-01T08:10:25+09:00' }])
    expect(popular.parse!(JSON.stringify({ data: [
      { key: 'n5be', name: ' Note ', publish_at: '2026-11-05T17:41:59.000+09:00', user: { urlname: 'hagetemasen' } },
      { key: 'no', name: 'Missing user' },
    ] }))).toEqual([{ id: 'n5be', title: 'Note', url: 'https://note.com/hagetemasen/n/n5be', publishedAt: '2026-11-05T17:41:59.000+09:00' }])
    expect(() => tistory.parse!('{}')).toThrow('Invalid Tistory popular posts')
    expect(() => popular.parse!('{}')).toThrow('Invalid note popular notes')
  })

  it('keeps the latest https conference call and open-data packages', () => {
    expect(calls.parse!(JSON.stringify([
      { title: 'AAAI', confs: [
        { year: 2021, id: 'aaai21', link: 'http://aaai.example/old', timeline: [{ deadline: '2020-09-09 23:59:59' }] },
        { year: 2026, id: 'aaai26', link: 'https://aaai.org/aaai26', timeline: [{ deadline: '2025-09-09 23:59:59' }] },
      ] },
      { title: 'Draft', confs: [{ year: 2026, id: 'draft', link: 'http://example.com/cfp' }] },
    ]))).toEqual([{ id: 'aaai26', title: 'AAAI 2026', url: 'https://aaai.org/aaai26', publishedAt: '2025-09-09 23:59:59' }])
    expect(packages.parse!(JSON.stringify({ success: true, result: { results: [
      { id: 'pkg', title: ' Procurement ', metadata_modified: '2026-11-05T07:00:52.114638', resources: [{ url: 'http://example.com/file' }, { url: 'https://example.com/file' }] },
      { id: 'bare', title: 'Bare', resources: [{ url: 'https://example.com/file?password=fixture' }] },
      { id: '', title: 'Missing' },
    ] } }))).toEqual([
      { id: 'pkg', title: 'Procurement', url: 'https://example.com/file', publishedAt: '2026-11-05T07:00:52.114638' },
      { id: 'bare', title: 'Bare' },
    ])
    expect(() => calls.parse!('{}')).toThrow('Invalid conference deadline list')
    expect(() => packages.parse!('{"success":false}')).toThrow('Invalid open-data package search')
  })

  it('parses Remote OK and Y Combinator job documents', () => {
    expect(jobs.parse!(JSON.stringify([{ legal: 'terms' }, { id: '42', position: ' Engineer ', url: 'https://remoteok.com/remote-jobs/42', date: '2026-01-01' }, { id: '43' }]))).toEqual([
      { id: '42', title: 'Engineer', url: 'https://remoteok.com/remote-jobs/42', publishedAt: '2026-01-01' },
    ])
    const page = { props: { jobPostings: [{ id: 7, title: ' Engineer ', url: '/companies/acme/jobs/abc', createdAt: '2026-01-01' }, { id: 8, title: ' ' }] } }
    const html = `<div data-page="${JSON.stringify(page).replaceAll('"', '&quot;')}"></div>`
    expect(yc.parse!(html)).toEqual([{ id: '7', title: 'Engineer', url: 'https://www.ycombinator.com/companies/acme/jobs/abc', publishedAt: '2026-01-01' }])
    expect(() => jobs.parse!('{}')).toThrow('Invalid Remote OK feed')
    expect(() => yc.parse!('<html></html>')).toThrow('Invalid Y Combinator jobs page')
  })

  it('parses a Google Groups topic index and ignores the author link', () => {
    const html = '<a class="ZLl54" href="./g/golang-nuts/c/vW5gkgIiTB8"><span class="z0zUgf">Jason</span></a><a class="ZLl54 Dysyo" href="./g/golang-nuts/c/vW5gkgIiTB8"><span class="o1DPKc">Protecting against &amp; CVE</span></a><a class="ZLl54" href="./g/golang-nuts/c/empty"><span class="o1DPKc"> </span></a>'
    expect(groups.parse!(html)).toEqual([{ id: 'vW5gkgIiTB8', title: 'Protecting against & CVE', url: 'https://groups.google.com/g/golang-nuts/c/vW5gkgIiTB8' }])
    expect(() => groups.parse!('<html></html>')).toThrow('Invalid Google Groups topic index')
  })

  it('resolves selected resources and rejects other flows and unsafe ids', () => {
    expect(inputSources.get('Naver Blog')!.resolve('ranto28', 'F5')?.href).toBe('https://rss.blog.naver.com/ranto28.xml')
    expect(inputSources.get('Naver Blog')!.resolve('../x', 'F2')).toBeUndefined()
    expect(inputSources.get('Tistory')!.resolve('jojoldu', 'F2')?.href).toBe('https://jojoldu.tistory.com/rss')
    expect(inputSources.get('Tistory')!.resolve('Jojoldu', 'F5')).toBeUndefined()
    expect(inputSources.get('note.com')!.resolve('hagetemasen', 'F2')?.href).toBe('https://note.com/hagetemasen/rss')
    expect(inputSources.get('note.com')!.resolve('hagetemasen', 'F4')).toBeUndefined()
    expect(inputSources.get('学术会议CFP')!.resolve('https://blog.neurips.cc', 'F2')?.href).toBe('https://blog.neurips.cc/feed/')
    expect(inputSources.get('高校实验室公告')!.resolve('https://www.cs.washington.edu', 'F4')?.href).toBe('https://www.cs.washington.edu/feed/')
    expect(inputSources.get('高校实验室公告')!.resolve('https://www.cs.washington.edu', 'F5')?.href).toBe('https://www.cs.washington.edu/feed/')
    expect(inputSources.get('政府公开数据公告')!.resolve('https://ckan.publishing.service.gov.uk', 'F4')?.href).toBe(packages.url)
    expect(inputSources.get('政府公开数据公告')!.resolve('https://ckan.publishing.service.gov.uk', 'F5')?.href).toBe(publicRoutes.find(route => route.sourceName === '政府公开数据公告' && route.flow === 'F5')!.url)
    expect(inputSources.get('Groups.io')!.resolve('BITX20', 'F3')?.href).toBe('https://groups.io/g/BITX20/rss')
    expect(inputSources.get('Groups.io')!.resolve('BITX20', 'F2')?.href).toBe('https://groups.io/g/BITX20/rss')
    expect(inputSources.get('Remote OK')!.resolve('golang', 'F2')?.href).toBe('https://remoteok.com/api?tag=golang')
    expect(inputSources.get('Y Combinator Jobs')!.resolve('software-engineer', 'F2')?.href).toBe('https://www.ycombinator.com/jobs/role/software-engineer')
    expect(groups.resolve('golang-nuts', 'F5')?.href).toBe('https://groups.google.com/g/golang-nuts')
    for (const input of ['http://example.com', 'https://user:pass@example.com/feed', 'https://example.com:8443', 'https://example.com/?q=1', 'https://example.com/#part', 'not a url']) {
      expect(inputSources.get('高校实验室公告')!.resolve(input, 'F5')).toBeUndefined()
      expect(inputSources.get('学术会议CFP')!.resolve(input, 'F2')).toBeUndefined()
      expect(inputSources.get('政府公开数据公告')!.resolve(input, 'F4')).toBeUndefined()
    }
    expect(inputSources.get('Remote OK')!.resolve('Go', 'F2')).toBeUndefined()
    expect(inputSources.get('Y Combinator Jobs')!.resolve('Software', 'F2')).toBeUndefined()
    expect(groups.resolve('golang/nuts', 'F3')).toBeUndefined()
    expect(groups.resolve('golang-nuts', 'F4')).toBeUndefined()
  })
})
