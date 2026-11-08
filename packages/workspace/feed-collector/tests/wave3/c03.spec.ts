import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c03.ts'

const anyObject: unknown = expect.any(Object)

const dedao = inputSources.get('得到')!

function home(cookies: readonly string[]): Response {
  return new Response('<!DOCTYPE html>', { headers: cookies.map(cookie => ['set-cookie', cookie] as [string, string]) })
}

describe('wave 3 group c03', () => {
  it('does not present one DeviantArt tag as every topic', () => {
    expect(publicRoutes.some(route => route.sourceName === 'DeviantArt')).toBe(false)
    expect(inputSources.has('DeviantArt')).toBe(false)
  })

  it('reads one Dedao teacher\'s public articles', async () => {
    expect(dedao.resolve('355', 'F5')?.href).toBe('https://aiquan.dedao.cn/aichannel/bauhinia/h5/class/sphere/teachers?teacher=355')
    expect(dedao.resolve('0355', 'F5')).toBeUndefined()
    expect(dedao.resolve('355', 'F1')).toBeUndefined()
    expect(dedao.maxRequests).toBe(2)
    const articles = [
      { id_str: '118607', enid: 'dA5eO3NDrGk8KP0g9bK2oxp9MRBzQP', title: ' 家长如何用Get笔记带孩子沉浸式整理错题？ ', publish_time: 1_766_592_000, summary: 'AI学习圈订阅用户专享课程' },
      { id: 118607, enid: 'dA5eO3NDrGk8KP0g9bK2oxp9MRBzQP', title: '重复' },
      { id: 9, title: '无链接', publish_time: 10, summary: '无链接' },
      { id_str: '8', title: '无链接' },
      { id_str: '0', title: '零' },
      { title: '缺编号' },
      { id_str: '7', title: '同名', summary: '同名' },
      { id: 1.5, title: '小数' },
    ]
    const fetchTeachers = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(home(['; path=/', 'junk', 'csrfToken=ncf0EdcIofz71A17zx1kImUZ; path=/', 'acw_tc=276082be17938823499197878e725bee2; path=/']))
      .mockResolvedValueOnce(Response.json({ h: { c: 0 }, c: { teacher_list: [
        null,
        [],
        'nope',
        { id: 307, article_list: [{ id_str: '1', title: '别人的课', enid: 'bbbbbbbb' }] },
        { id: '355', article_list: [null, ...articles, { id: 10_000_000_000_000, title: '过长编号' }, ...Array.from({ length: 28 }, (_, index) => ({ id: 2000 + index, title: `课 ${index}`, enid: `abc${index}defgh` }))] },
        { id: 4 },
      ] } }))
    const url = dedao.resolve('355', 'F5')!
    const items = await dedao.readFixed!(url, fetchTeachers)
    expect(items).toHaveLength(30)
    expect(items[0]).toEqual({
      id: '118607', title: '家长如何用Get笔记带孩子沉浸式整理错题？',
      url: 'https://aiquan.dedao.cn/learn?id=dA5eO3NDrGk8KP0g9bK2oxp9MRBzQP',
      publishedAt: '2025-12-24T16:00:00.000Z', summary: 'AI学习圈订阅用户专享课程',
    })
    expect(items[1]).toEqual({ id: '9', title: '无链接' })
    expect(items[2]).toEqual({ id: '8', title: '无链接' })
    expect(items[3]).toEqual({ id: '7', title: '同名' })
    expect(fetchTeachers).toHaveBeenNthCalledWith(1, 'https://aiquan.dedao.cn/', expect.objectContaining({ headers: anyObject }))
    const init = fetchTeachers.mock.calls[1]?.[1]
    expect(fetchTeachers.mock.calls[1]?.[0]).toBe('https://aiquan.dedao.cn/aichannel/bauhinia/h5/class/sphere/teachers')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe('{}')
    const headers = new Headers(init?.headers)
    expect(headers.get('xi-csrf-token')).toBe('ncf0EdcIofz71A17zx1kImUZ')
    expect(headers.get('cookie')).toContain('csrfToken=ncf0EdcIofz71A17zx1kImUZ')
    expect(headers.get('cookie')).not.toContain('junk')

    fetchTeachers.mockResolvedValueOnce(home(['csrfToken=ncf0EdcIofz71A17zx1kImUZ']))
    fetchTeachers.mockResolvedValueOnce(Response.json({ h: { c: 0 }, c: { teacher_list: [{ id: 1, article_list: [] }] } }))
    expect(await dedao.readFixed!(url, fetchTeachers)).toEqual([])
    fetchTeachers.mockResolvedValueOnce(home(['csrfToken=ncf0EdcIofz71A17zx1kImUZ']))
    fetchTeachers.mockResolvedValueOnce(Response.json({ h: { c: 0 }, c: { teacher_list: [{ id: 355 }] } }))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Invalid Dedao teachers')
    fetchTeachers.mockResolvedValueOnce(home(['csrfToken=ncf0EdcIofz71A17zx1kImUZ']))
    fetchTeachers.mockResolvedValueOnce(Response.json({ h: { c: 401 }, c: {} }))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Invalid Dedao teachers')
    fetchTeachers.mockResolvedValueOnce(home(['csrfToken=ncf0EdcIofz71A17zx1kImUZ']))
    fetchTeachers.mockResolvedValueOnce(new Response('nope'))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Invalid Dedao teachers')
    fetchTeachers.mockResolvedValueOnce(home(['acw_tc=only']))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Invalid Dedao session')
    fetchTeachers.mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Dedao returned HTTP 403')
    fetchTeachers.mockResolvedValueOnce(home(['csrfToken=ncf0EdcIofz71A17zx1kImUZ']))
    fetchTeachers.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(dedao.readFixed!(url, fetchTeachers)).rejects.toThrow('Dedao returned HTTP 500')
    await expect(dedao.readFixed!(new URL('https://aiquan.dedao.cn/aichannel/bauhinia/h5/class/sphere/teachers'), fetchTeachers)).rejects.toThrow('Invalid Dedao teacher')
  })
})
