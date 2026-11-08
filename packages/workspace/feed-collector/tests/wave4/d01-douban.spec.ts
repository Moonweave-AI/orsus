import { describe, expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { routes } from '../../src/routes.ts'

function review(id: string, account: string, title: string) {
  return `<div class="main review-item" id="${id}">
    <header class="main-hd"><a class="name" href="https://www.douban.com/people/${account}/">Author</a>
    <span class="main-meta">2026-11-05 21:14:43</span></header>
    <div class="main-bd"><h2><a href="https://movie.douban.com/review/${id}/">${title}</a></h2>
    <div class="short-content"><p class="spoiler-tip">Spoiler warning</p>Visible excerpt <a href="javascript:;">Expand</a></div></div>
  </div>`
}

describe('Douban author reviews', () => {
  it('routes creator updates to a selected account and preserves community readers', () => {
    const adapter = getInputAdapter('豆瓣', 'F5')!
    expect(adapter.resolve('281976266', 'F5')?.href).toBe('https://www.douban.com/people/281976266/reviews')
    expect(adapter.resolve('w_070610', 'F5')?.href).toBe('https://www.douban.com/people/w_070610/reviews')
    expect(adapter.resolve('../review/latest', 'F5')).toBeUndefined()
    expect(routes.some(route => route.sourceName === '豆瓣' && route.flow === 'F5')).toBe(false)
    expect(getInputAdapter('豆瓣', 'F2')?.fixedOrigin).toBe('https://m.douban.com')
    expect(getInputAdapter('豆瓣', 'F3')?.fixedOrigin).toBe('https://m.douban.com')
  })

  it('accepts canonical reviews by the selected author and rejects a fallback or login page', async () => {
    const adapter = getInputAdapter('豆瓣', 'F5')!
    const url = adapter.resolve('281976266', 'F5')!
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`<div class="review-list chart">${review('17889427', '281976266', 'Selected &amp; approved')}${review('17889738', 'w_070610', 'Different author')}</div>`))
      .mockResolvedValueOnce(new Response(`<div class="review-list">${review('17889738', 'w_070610', 'Different author')}</div>`))
      .mockResolvedValueOnce(new Response('<html><title>Login</title></html>'))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([{
      id: '17889427', title: 'Selected & approved', url: 'https://movie.douban.com/review/17889427/', publishedAt: '2026-11-05T21:14:43+08:00',
      summary: 'Visible excerpt',
    }])
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('Douban returned no verified reviews for the selected author')
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('Douban author reviews are unavailable')
  })
})
