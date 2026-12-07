import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c18.ts'

const qyer = inputSources.get('穷游')!
const cvf = inputSources.get('CVF Open Access')!

function qyerPage(forum: string, list: readonly unknown[]): string {
  const state = {
    renderData: {
      data: {
        forum: { id: forum, url: `https://m.qyer.com/bbs/forum-${forum}-1.html` },
        threads: { list },
      },
    },
  }
  return `<script>window.__INITIAL_STATE__=${JSON.stringify(state)};(function(){})</script>`
}

function thread(id: number | string, subject = ` 主题 ${id} `, username = '作者'): Record<string, unknown> {
  return {
    id,
    subject,
    url: `https://m.qyer.com/bbs/thread-${id}-1.html`,
    user: { username },
  }
}

function paper(slug: string, title: string, author: string, conference = 'CVPR2025'): string {
  return [
    `<dt class="ptitle"><br><a href="/content/${conference}/html/${slug}.html">${title}</a></dt>`,
    `<form><input type="hidden" name="query_author" value="${author}"></form>`,
  ].join('')
}

function search(author: string, rows: string): string {
  return `<p><i>Results for "${author}".</i></p>${rows}`
}

it('resolves one Qyer board and one CVF author search', () => {
  expect(publicRoutes).toEqual([])
  expect([...inputSources.keys()]).toEqual(['穷游', 'CVF Open Access'])
  expect(qyer.resolve('57', 'F3')?.href).toBe('https://m.qyer.com/bbs/forum-57-1.html')
  expect(qyer.resolve('0', 'F3')).toBeUndefined()
  expect(qyer.resolve('10000', 'F3')).toBeUndefined()
  expect(qyer.resolve('57', 'F5')).toBeUndefined()
  expect(cvf.resolve('CVPR2025/Kaiming He', 'F5')?.href).toBe('https://openaccess.thecvf.com/CVPR2025?query_author=Kaiming+He')
  expect(cvf.resolve('CVPR2019/Kaiming He', 'F5')).toBeUndefined()
  expect(cvf.resolve('CVPR2025/', 'F5')).toBeUndefined()
  expect(cvf.resolve('Kaiming He', 'F5')).toBeUndefined()
  expect(cvf.resolve('CVPR2025/Kaiming He', 'F4')).toBeUndefined()
  expect(qyer.fixedOrigin).toBe('https://m.qyer.com')
  expect(cvf.fixedOrigin).toBe('https://openaccess.thecvf.com')
  expect([qyer, cvf].every(adapter => adapter.maxRequests === 1)).toBe(true)
})

it('parses Qyer board threads and drops rows that are not that board list', () => {
  const list = [
    thread(3973972, ' 【N刷日本】 ', '背包玩世界'),
    thread('3972859', '西班牙法国', '西班牙法国'),
    { id: 1.5, subject: '小数', url: 'https://m.qyer.com/bbs/thread-1-1.html' },
    { id: 0, subject: '零', url: 'https://m.qyer.com/bbs/thread-0-1.html' },
    { id: 12, subject: '  ', url: 'https://m.qyer.com/bbs/thread-12-1.html' },
    { id: 13, subject: '错链', url: 'https://bbs.qyer.com/thread-13-1.html' },
    thread(3973972, '重复'),
    { id: 'no', subject: '坏编号', url: 'https://m.qyer.com/bbs/thread-no-1.html' },
    { id: 10_000_000_000_000, subject: '过长', url: 'https://m.qyer.com/bbs/thread-10000000000000-1.html' },
    null,
  ]
  expect(qyer.parse!(qyerPage('57', list))).toEqual([
    { id: '3973972', title: '【N刷日本】', url: 'https://m.qyer.com/bbs/thread-3973972-1.html', summary: '背包玩世界' },
    { id: '3972859', title: '西班牙法国', url: 'https://m.qyer.com/bbs/thread-3972859-1.html' },
  ])
  expect(qyer.parse!(qyerPage('57', [thread(8)]).replace('"id":"57"', '"id":57'))).toEqual([
    { id: '8', title: '主题 8', url: 'https://m.qyer.com/bbs/thread-8-1.html', summary: '作者' },
  ])
  const many = Array.from({ length: 31 }, (_, index) => thread(index + 1))
  expect(qyer.parse!(qyerPage('14', many))).toHaveLength(30)
  expect(qyer.parse!(qyerPage('2', []))).toEqual([])
  expect(() => qyer.parse!('<html></html>')).toThrow('Invalid Qyer forum')
  expect(() => qyer.parse!('window.__INITIAL_STATE__={;(function()')).toThrow('Invalid Qyer forum')
  expect(() => qyer.parse!('window.__INITIAL_STATE__=null;(function()')).toThrow('Invalid Qyer forum')
  expect(() => qyer.parse!(qyerPage('57', [{ id: 9, subject: '无链接' }]))).toThrow('Invalid Qyer forum')
  expect(() => qyer.parse!('window.__INITIAL_STATE__={"renderData":{}};(function()')).toThrow('Invalid Qyer forum')
  const parseJson = JSON.parse
  JSON.parse = () => { throw new TypeError('boom') }
  try {
    expect(() => qyer.parse!('window.__INITIAL_STATE__={};(function()')).toThrow(TypeError)
  } finally {
    JSON.parse = parseJson
  }
})

it('reads a Qyer forum only when the page board matches the requested id', async () => {
  const url = qyer.resolve('57', 'F3')!
  const fetchOk = vi.fn<typeof fetch>(async () => new Response(qyerPage('57', [thread(3973972, '九州')])))
  await expect(qyer.readFixed!(url, fetchOk)).resolves.toEqual([
    { id: '3973972', title: '九州', url: 'https://m.qyer.com/bbs/thread-3973972-1.html', summary: '作者' },
  ])
  expect(fetchOk.mock.calls[0]?.[1]).toEqual({ headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  const mismatch = vi.fn<typeof fetch>(async () => new Response(qyerPage('14', [thread(1, '法国')])))
  await expect(qyer.readFixed!(url, mismatch)).rejects.toThrow('Invalid Qyer forum')
  const denied = vi.fn<typeof fetch>(async () => new Response('no', { status: 503 }))
  await expect(qyer.readFixed!(url, denied)).rejects.toThrow('Qyer returned HTTP 503')
  await expect(qyer.readFixed!(new URL('https://m.qyer.com/bbs/'), fetchOk)).rejects.toThrow('Invalid Qyer forum')
})

it('parses CVF author papers and ignores rows that do not name that author', () => {
  const html = search('Kaiming He', [
    paper('Zhu_Transformers_without_Normalization_CVPR_2025_paper', 'Transformers &amp; Norms', 'Kaiming He'),
    paper('Other_Paper_CVPR_2025_paper', 'Not this author', 'Yann LeCun'),
    paper('Zhu_Transformers_without_Normalization_CVPR_2025_paper', '重复', 'Kaiming He'),
    '<dt class="ptitle"><br><a href="/not-a-paper.html">坏链接</a></dt>',
    paper('Blank_CVPR_2025_paper', '   ', 'Kaiming He'),
  ].join(''))
  expect(cvf.parse!(html)).toEqual([
    {
      id: 'Zhu_Transformers_without_Normalization_CVPR_2025_paper',
      title: 'Transformers & Norms',
      url: 'https://openaccess.thecvf.com/content/CVPR2025/html/Zhu_Transformers_without_Normalization_CVPR_2025_paper.html',
      summary: 'Kaiming He',
    },
  ])
  const rows = Array.from({ length: 31 }, (_, index) => paper(`Paper_${index + 1}_CVPR_2025_paper`, `Paper ${index + 1}`, 'Kaiming He')).join('')
  expect(cvf.parse!(search('Kaiming He', rows))).toHaveLength(30)
  expect(cvf.parse!(search('Kaiming He', ''))).toEqual([])
  expect(cvf.parse!(search("O'Brien", paper('Quoted_CVPR_2025_paper', 'Quoted', 'O&#39;Brien')))).toEqual([{
    id: 'Quoted_CVPR_2025_paper',
    title: 'Quoted',
    url: 'https://openaccess.thecvf.com/content/CVPR2025/html/Quoted_CVPR_2025_paper.html',
    summary: "O'Brien",
  }])
  expect(() => cvf.parse!(search('Kaiming He', paper('Only_CVPR_2025_paper', 'Only', 'Other Person')))).toThrow('Invalid CVF author papers')
  expect(() => cvf.parse!('<html>no results</html>')).toThrow('Invalid CVF author papers')
  expect(() => cvf.parse!(search('!!!', paper('Bad_CVPR_2025_paper', 'Bad', '!!!')))).toThrow('Invalid CVF author papers')
})

it('posts the CVF author query and keeps papers from that conference', async () => {
  const url = cvf.resolve('CVPR2025/Kaiming He', 'F5')!
  const body = search('Kaiming He', paper('Zhu_Transformers_without_Normalization_CVPR_2025_paper', 'Transformers without Normalization', 'Kaiming He'))
  const fetchOk = vi.fn<typeof fetch>(async () => new Response(body))
  await expect(cvf.readFixed!(url, fetchOk)).resolves.toEqual([{
    id: 'Zhu_Transformers_without_Normalization_CVPR_2025_paper',
    title: 'Transformers without Normalization',
    url: 'https://openaccess.thecvf.com/content/CVPR2025/html/Zhu_Transformers_without_Normalization_CVPR_2025_paper.html',
    summary: 'Kaiming He',
  }])
  const target = fetchOk.mock.calls[0]?.[0]
  expect(target instanceof URL ? target.href : '').toBe('https://openaccess.thecvf.com/CVPR2025')
  expect(fetchOk.mock.calls[0]?.[1]).toEqual({
    method: 'POST',
    headers: { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': DEFAULT_USER_AGENT },
    body: 'query_author=Kaiming+He',
  })
  const empty = vi.fn<typeof fetch>(async () => new Response(search('Kaiming He', '')))
  await expect(cvf.readFixed!(url, empty)).resolves.toEqual([])
  const other = vi.fn<typeof fetch>(async () => new Response(search('Other', paper('X_CVPR_2024_paper', 'Elsewhere', 'Other', 'CVPR2024'))))
  await expect(cvf.readFixed!(url, other)).rejects.toThrow('Invalid CVF author papers')
  const wrongConference = vi.fn<typeof fetch>(async () => new Response(search('Kaiming He', paper('X_CVPR_2024_paper', 'Elsewhere', 'Kaiming He', 'CVPR2024'))))
  await expect(cvf.readFixed!(url, wrongConference)).rejects.toThrow('Invalid CVF author papers')
  const denied = vi.fn<typeof fetch>(async () => new Response('no', { status: 502 }))
  await expect(cvf.readFixed!(url, denied)).rejects.toThrow('CVF returned HTTP 502')
  await expect(cvf.readFixed!(new URL('https://openaccess.thecvf.com/CVPR1999?query_author=Kaiming+He'), fetchOk)).rejects.toThrow('Invalid CVF author papers')
  await expect(cvf.readFixed!(new URL('https://openaccess.thecvf.com/CVPR2025?query_author=A'), fetchOk)).rejects.toThrow('Invalid CVF author papers')
  await expect(cvf.readFixed!(new URL('https://openaccess.thecvf.com/CVPR2025'), fetchOk)).rejects.toThrow('Invalid CVF author papers')
  const unmarked = vi.fn<typeof fetch>(async () => new Response('<html>no marker</html>'))
  await expect(cvf.readFixed!(url, unmarked)).rejects.toThrow('Invalid CVF author papers')
})
