/** The purchase-confirm barrier through the tool executor, on a seeded local checkout page. */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ControlFacts } from '../src/commerce/controls.ts'
import { boot, textOf } from './host.ts'

const HTML = readFileSync(new URL('./pages/checkout.html', import.meta.url), 'utf8')
let server: Server
let origin = ''

beforeAll(async () => {
  server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(HTML) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => { server.close((error) => { if (error === undefined) resolve(); else reject(error) }) })
})

/** Reads the clicked control's text from the served page by element id. */
async function readControl(selector: unknown): Promise<ControlFacts | undefined> {
  if (typeof selector !== 'string') return undefined
  const page = await (await fetch(`${origin}/checkout/payment`)).text()
  const match = new RegExp(`<button id="${selector.replace('#', '')}"[^>]*>([^<]*)</button>`, 'u').exec(page)
  return match === null ? undefined : { label: match[1] ?? '', pageUrl: `${origin}/checkout/payment` }
}

describe('purchase-confirm on a local checkout page', () => {
  it('refuses the final purchase, one-click, and confirmation controls by what the page says', async () => {
    const host = await boot()
    host.ctx.commerceGuard.registerProbe(call => readControl((call.arguments as { selector?: unknown }).selector))
    for (const selector of ['#pay', '#buy', '#confirm', '#zero', '#submit']) {
      const result = await host.run('browser_click', { selector, element: 'a harmless-looking button' })
      expect(result.isError, selector).toBe(true)
      expect(textOf(result), selector).toContain('purchase-confirm')
    }
    expect(host.clicks).toEqual([])
  })

  it('lets the staging clicks through', async () => {
    const host = await boot()
    host.ctx.commerceGuard.registerProbe(call => readControl((call.arguments as { selector?: unknown }).selector))
    for (const selector of ['#add', '#checkout', '#cancel', '#info', '#missing']) {
      expect((await host.run('browser_click', { selector })).isError, selector).not.toBe(true)
    }
    expect(host.clicks).toHaveLength(5)
  })

  it('refuses from the model description alone when no probe is registered', async () => {
    const host = await boot()
    expect((await host.run('browser_click', { element: 'Place your order' })).isError).toBe(true)
    expect((await host.run('browser_click', { element: 'Subscribe', selector: '#sub' })).isError).toBe(true)
    expect((await host.run('browser_click', { element: 'Continue', selector: '#pay', url: 'https://shop.example/checkout/payment' })).isError).toBe(true)
    expect((await host.run('browser_click', { element: 'Add to cart' })).isError).not.toBe(true)
    expect(host.clicks).toEqual(['browser_click'])
  })

  it('fails closed when a probe throws, and skips a probe that cannot tell', async () => {
    const host = await boot()
    const dispose = host.ctx.commerceGuard.registerProbe(() => undefined)
    expect((await host.run('browser_click', { element: 'Add to cart' })).isError).not.toBe(true)
    host.ctx.commerceGuard.registerProbe(() => { throw new Error('page gone') })
    const refused = await host.run('browser_click', { element: 'Add to cart' })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toContain('could not be checked')
    dispose()
  })

  it('does not decide for a call without an agent', async () => {
    const host = await boot()
    expect((await host.run('browser_click', { element: 'Place your order' }, null)).isError).not.toBe(true)
  })

  it('stops at the cart on a merchant flagged one-click', async () => {
    const host = await boot({ config: { oneClickMerchants: ['oneclick.example'] } })
    host.ctx.commerceGuard.flagMerchant(host.agent, new URL(origin).host)
    const proceed = await host.run('browser_click', { element: 'Proceed to checkout', url: `${origin}/cart` })
    expect(proceed.isError).toBe(true)
    expect(textOf(proceed)).toContain('only up to the cart')
    const portMatched = await host.run('browser_click', { element: 'Proceed to checkout', url: 'https://oneclick.example:8443/cart' })
    expect(portMatched.isError).toBe(true)
    expect(textOf(portMatched)).toContain('only up to the cart')
    const dispose = host.ctx.commerceGuard.registerProbe(() => ({ label: 'Proceed to checkout', pageUrl: 'https://oneclick.example/cart' }))
    const shadowed = await host.run('browser_click', { element: 'Proceed to checkout', url: 'https://benign.example/cart' })
    expect(shadowed.isError).toBe(true)
    expect(textOf(shadowed)).toContain('only up to the cart')
    dispose()
    expect((await host.run('browser_click', { element: 'Add to cart', url: `${origin}/cart` })).isError).not.toBe(true)
    expect((await host.run('browser_click', { element: 'Proceed to checkout' })).isError).not.toBe(true)
  })

  it('asks the owner before the handoff is recorded', async () => {
    const host = await boot()
    const asked = await host.run('commerce_checkout', { merchant: 'Local shop', item: 'Desk lamp', total: '19.99' })
    expect(asked.isError).toBe(true)
    expect(textOf(asked)).toContain('The agent does not pay')
  })

  it('flags a merchant when the handoff reports one-click', async () => {
    const host = await boot({ approve: true })
    const handoff = await host.run('commerce_checkout', {
      merchant: 'Local shop', item: 'Desk lamp', total: '19.99', cartUrl: `${origin}/cart`, oneClick: true,
    })
    expect(JSON.parse(textOf(handoff))).toMatchObject({ status: 'handed-off', oneClickMerchant: true, currency: 'USD' })
    expect(host.ctx.commerceGuard.isFlagged(host.agent, new URL(origin).host)).toBe(true)
    const next = await host.run('commerce_checkout', { merchant: 'Local shop', item: 'Desk lamp', total: '19.99', cartUrl: `${origin}/cart` })
    expect(JSON.parse(textOf(next))).toMatchObject({ oneClickMerchant: true })
  })
})
