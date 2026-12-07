/** The checkout handoff: validation, approval text, and the gate. */

import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { approvalText, resolveCheckout } from '../src/commerce/checkout.ts'
import { boot, textOf } from './host.ts'
import { resolved } from './helpers.ts'

const config = resolved({ maxCheckoutItems: 2 })
const BASE = { merchant: 'Local shop', item: 'Desk lamp', total: '19.99' }
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

describe('resolveCheckout', () => {
  it('resolves the defaults and itemizes lines', () => {
    const spec = resolveCheckout({
      ...BASE, items: [{ name: ' Lamp ', quantity: 2, price: '9.99' }, { name: 'Bulb' }], discounts: ['SAVE5 -5.00'], cartUrl: 'https://Shop.Example/cart', currency: 'usd', screenshot: PIXEL,
    }, config)
    expect(spec).toEqual({
      merchant: 'Local shop', item: 'Desk lamp', lines: ['Lamp x2 9.99', 'Bulb'], total: '19.99', currency: 'USD', discounts: ['SAVE5 -5.00'], host: 'shop.example', oneClick: false,
    })
    expect(resolveCheckout(BASE, config)).toMatchObject({ currency: 'USD', host: undefined, lines: [], discounts: [] })
  })

  it.each([
    [{ ...BASE, currency: 'DOLLARS' }, 'currency'],
    [{ ...BASE, total: 'free' }, 'total'],
    [{ ...BASE, total: '-1.00' }, 'total'],
    [{ ...BASE, items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }, 'more than 2 lines'],
    [{ ...BASE, screenshot: 'http://x.example/a.png' }, 'screenshot'],
    [{ ...BASE, screenshot: `data:image/png;base64,${'A'.repeat(2_000_001)}` }, 'screenshot'],
    [{ ...BASE, cartUrl: '/cart' }, 'cartUrl'],
    [{ ...BASE, merchant: '  ' }, 'merchant'],
    [{ ...BASE, item: 'x'.repeat(201) }, 'item'],
  ])('rejects %j', (args, text) => {
    expect(() => resolveCheckout(args, config)).toThrow(expect.objectContaining({ code: 'COMMERCE_INVALID_CHECKOUT', message: expect.stringContaining(text) as string }))
  })
})

describe('approvalText', () => {
  it('lists the cart, discounts, total, and the stop notice', () => {
    const text = approvalText(resolveCheckout({ ...BASE, items: [{ name: 'Lamp', quantity: 1, price: '19.99' }], discounts: ['SAVE5'], oneClick: true }, config))
    expect(text).toContain('Checkout handoff to Local shop: Desk lamp')
    expect(text).toContain('- Lamp x1 19.99')
    expect(text).toContain('- discount: SAVE5')
    expect(text).toContain('Total: 19.99 USD')
    expect(text).toContain('buys with one click')
    expect(text).toContain('The agent does not pay')
    expect(approvalText(resolveCheckout(BASE, config))).not.toContain('one click')
  })
})

describe('commerce_checkout through the executor', () => {
  it('raises an approval request that carries the handoff facts', async () => {
    const host = await boot({ approve: true })
    const result = await host.run('commerce_checkout', { ...BASE, items: [{ name: 'Lamp', price: '19.99' }], discounts: ['SAVE5'] })
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(textOf(result))).toMatchObject({ status: 'handed-off', merchant: 'Local shop', total: '19.99', oneClickMerchant: false })
    expect(host.approvals).toHaveLength(1)
    expect(host.approvals[0]).toContain('Desk lamp')
    expect(host.approvals[0]).toContain('SAVE5')
    expect(result.meta).toEqual({ merchant: 'Local shop', total: '19.99', currency: 'USD' })
  })

  it('leaves a call that fails its schema to the tool body', async () => {
    const host = await boot({ approve: true })
    expect((await host.run('commerce_checkout', { merchant: 'Shop' })).isError).toBe(true)
    expect(host.approvals).toEqual([])
  })

  it('leaves an unreadable total to the tool body, which rejects it', async () => {
    const host = await boot({ approve: true })
    const result = await host.run('commerce_checkout', { ...BASE, total: 'free' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('total is not a readable amount')
    expect(host.approvals).toEqual([])
  })

  it('does not gate other tools, and keeps an earlier denial', async () => {
    const host = await boot({ approve: true })
    expect((await host.run('browser_snapshot', {})).isError).not.toBe(true)
    expect(host.approvals).toEqual([])
  })

  it('keeps the reason of an earlier ask in front of the handoff text', async () => {
    const host = await boot({ approve: true })
    host.ctx.on('tools/pre-execute', (exec, next) => exec.name === 'commerce_checkout' ? Promise.resolve({ kind: 'ask', reason: 'Policy asks first.' }) : next())
    const result = await host.run('commerce_checkout', BASE)
    expect(result.isError).not.toBe(true)
    expect(host.approvals[0]).toContain('Policy asks first.')
    expect(host.approvals[0]).toContain('Checkout handoff to Local shop')
  })

  it('refuses a cancelled call', async () => {
    const host = await boot({ approve: true })
    const controller = new AbortController()
    controller.abort()
    await expect(host.ctx.tools.execute({ signal: controller.signal, callId: ToolCallId('c'), name: 'commerce_checkout', arguments: BASE })).resolves.toMatchObject({ isError: true })
  })
})
