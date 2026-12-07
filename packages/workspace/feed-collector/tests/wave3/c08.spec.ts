import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c08.ts'

const parse = publicRoutes.find(route => route.sourceName === 'Ars Technica' && route.flow === 'F4')!.parse!

function row(rank: number, href: string, title: string): string {
  return `<span class="shrink-0 text-green-400">${rank}.</span>\n<a class="most-read-title extra" href="${href}">${title}</a>`
}

function page(list: string, outside = ''): string {
  const before = '<a class="most-read-title" href="https://arstechnica.com/science/2026/11/before/">Before</a>'
  const head = `<div class="component-most-read">${list}</div>`
  return `${before}${head}<div class="most-read-customize"></div>${outside}`
}

describe('c08 Ars Most Read', () => {
  it('reads the ranked homepage list and ignores other stories', () => {
    const longTitle = `Long ${'a'.repeat(600)}`
    const body = page(
      [
        row(9, 'https://arstechnica.com/science/2026/11/early/', 'Early'),
        row(1, 'https://arstechnica.com/space/2026/11/texas/', 'Tom &amp; Jerry&#039;s\nlaunch'),
        row(2, 'https://arstechnica.com/tech-policy/2026/11/fcc/', longTitle),
      ].join(''),
      row(1, 'https://arstechnica.com/cars/2026/11/outside/', 'Outside'),
    )
    expect(parse(body)).toEqual([
      { id: 'space/2026/11/texas', title: "Tom & Jerry's launch", url: 'https://arstechnica.com/space/2026/11/texas/' },
      { id: 'tech-policy/2026/11/fcc', title: longTitle.slice(0, 512), url: 'https://arstechnica.com/tech-policy/2026/11/fcc/' },
    ])
    expect(publicRoutes).toEqual([
      { sourceName: 'Ars Technica', flow: 'F4', url: 'https://arstechnica.com/', userAgent: DEFAULT_USER_AGENT, parse },
    ])
    expect(inputSources.size).toBe(0)
  })

  it('keeps the rank prefix and stops at 30 stories', () => {
    const prefix = page([
      row(1, 'https://arstechnica.com/science/2026/11/one/', 'One'),
      row(2, 'https://arstechnica.com/science/2026/11/one/', 'Repeat'),
      row(3, 'https://arstechnica.com/science/2026/11/three/', 'Three'),
    ].join(''))
    expect(parse(prefix)).toEqual([
      { id: 'science/2026/11/one', title: 'One', url: 'https://arstechnica.com/science/2026/11/one/' },
    ])
    const rows = Array.from({ length: 31 }, (_, index) => {
      const rank = index + 1
      return row(rank, `https://arstechnica.com/science/2026/11/story-${rank}/`, `Story ${rank}`)
    }).join('')
    const items = parse(page(rows))
    expect(items).toHaveLength(30)
    expect(items[29]).toMatchObject({ id: 'science/2026/11/story-30', title: 'Story 30' })
  })

  it('rejects a page without a usable Most Read list', () => {
    expect(() => parse('<html></html>')).toThrow('Invalid Ars most read')
    expect(() => parse('<div class="component-most-read">open')).toThrow('Invalid Ars most read')
    const broken = page([
      row(2, 'https://arstechnica.com/science/2026/11/skip/', 'Skip'),
      row(1, 'https://arstechnica.com/science/2026/11/blank/', '   '),
      row(1, 'https://example.com/science/2026/11/elsewhere/', 'Elsewhere'),
    ].join(''))
    expect(() => parse(broken)).toThrow('Invalid Ars most read')
  })
})
