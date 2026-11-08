import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../src/feed-sources/index.ts'

const target = 'https://www.producthunt.com/products?order=most_followed&parentTopic=shopping&period=all-time&topic=e-commerce'
const heading = '<h1>Best E-Commerce products on Product Hunt</h1>'
const lead = '<h2>Discover the best E-Commerce products of all time as chosen by Product Hunt users.</h2>'

async function read(html: string, current = target) {
  const dom = new JSDOM(html, { url: current, runScripts: 'outside-only' })
  try {
    const goto = vi.fn(async (url: string) => { expect(url).toBe(target) })
    const evaluate = async (callback: (arg: string) => unknown, value: string): Promise<unknown> =>
      dom.window.eval(`(${String(callback)})(${JSON.stringify(value)})`)
    const page = new Proxy({} as IPage, {
      get(_target, name) {
        if (name === 'goto') return goto
        if (name === 'evaluate') return evaluate
        throw new Error(`Unexpected browser method ${String(name)}`)
      },
    })
    const source = openCliFeedDescriptors.find(descriptor => descriptor.sourceName === 'Product Hunt商店发现')
    expect(source?.publicVerificationUrl).toBe('https://www.producthunt.com/topics/e-commerce')
    const reader = source?.commands.F4
    if (reader?.driver !== 'local') throw new Error('Product Hunt store ranking reader unavailable')
    return await reader.read({ page, args: {}, fetch })
  } finally {
    dom.window.close()
  }
}

function card(rank: number, name: string): string {
  return `<a href="/products/${name.toLowerCase()}">${rank}. ${name}
    Product card</a>`
}

it('keeps the native E-Commerce positions while skipping the promo and duplicate product', async () => {
  const tail = Array.from({ length: 7 }, (_, index) => card(index + 3, `Product-${index + 3}`)).join('')
  const html = `${card(1, 'Outside')}${heading}${lead}${card(1, 'Amazon')}<a href="/products/promo">Promoted</a>
    ${card(2, 'Stackfix')}${tail}${card(10, 'Amazon')}`
  const items = await read(html)
  expect(items).toHaveLength(9)
  expect(items).toMatchObject([
    { id: 'amazon', title: 'Amazon', url: 'https://www.producthunt.com/products/amazon',
      summary: 'Product Hunt · E-Commerce all-time board #1 · Amazon Product card' },
    { id: 'stackfix' },
    ...Array.from({ length: 7 }, (_, index) => ({ id: `product-${index + 3}` })),
  ])
})

it('classifies a verification page and rejects a different topic or partial order', async () => {
  await expect(read('<title>Just a moment...</title>')).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  await expect(read(`${heading}${lead}${card(1, 'Amazon')}`, target.replace('e-commerce', 'food-delivery')))
    .rejects.toThrow('Product Hunt E-Commerce ranking unavailable')
  await expect(read(`${heading}${lead}${card(2, 'Amazon')}`)).rejects.toThrow('Product Hunt E-Commerce ranking unavailable')
})
