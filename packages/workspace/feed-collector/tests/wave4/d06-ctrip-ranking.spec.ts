import { describe, expect, it, vi } from 'vitest'
import { ctripRankingInputs } from '../../src/platform-batches/wave4/d06-ctrip-ranking.ts'

const adapter = ctripRankingInputs[0]![1]
const read = adapter.readFixed!
const board = 'https://m.ctrip.com/webapp/xranking/cranking/crankingCity/100001406590.html'
const attraction = 'https://m.ctrip.com/webapp/you/gspoi/sight/104/0.html?poiId=76342&rankingId=100001406590'
const title = '成都大熊猫繁育研究基地'

function page(url = attraction, position = 1, canonical = board): Response {
  const list = {
    '@type': 'ItemList', name: '成都必打卡', url: board, numberOfItems: 26,
    itemListElement: [{ position, url, name: title, item: { '@type': 'TouristAttraction', url, name: title, description: '熊猫基地' } }],
  }
  return new Response(`<link rel="canonical" href="${canonical}"><script type="application/ld+json">${JSON.stringify(list)}</script>`)
}

describe('Ctrip destination rankings', () => {
  it('accepts only a provider ranking URL or its exact numeric identity', () => {
    expect(adapter.resolve(board, 'F4')?.href).toBe(board)
    expect(adapter.resolve('100001406590', 'F4')?.href).toBe(board)
    expect(adapter.resolve(board, 'F5')).toBeUndefined()
    expect(adapter.resolve(board + '?ref=external', 'F4')).toBeUndefined()
    expect(adapter.resolve(board.replace('m.ctrip.com', 'elsewhere.test'), 'F4')).toBeUndefined()
    expect(adapter.resolve('https://www.ctrip.com/', 'F4')).toBeUndefined()
  })

  it('retains the selected named ranking and native attraction identities', async () => {
    const request = vi.fn<typeof fetch>(async () => page())
    expect(await read(new URL(board), request)).toEqual([{
      id: '76342', url: attraction, title, summary: '成都必打卡 · #1/26 · 熊猫基地',
    }])
    expect(request).toHaveBeenCalledOnce()
  })

  it('rejects other rankings, positions and attraction origins', async () => {
    const target = new URL(board)
    await expect(read(target, async () => page(attraction, 2))).rejects.toThrow('Invalid Ctrip ranked attraction')
    await expect(read(target, async () => page(attraction.replace('100001406590', '100001406672')))).rejects.toThrow('Invalid Ctrip ranked attraction')
    await expect(read(target, async () => page(attraction.replace('m.ctrip.com', 'elsewhere.test')))).rejects.toThrow('Invalid Ctrip ranked attraction')
    await expect(read(target, async () => page(attraction, 1, board.replace('100001406590', '100001406672')))).rejects.toThrow('Unexpected Ctrip ranking page')
  })
})
