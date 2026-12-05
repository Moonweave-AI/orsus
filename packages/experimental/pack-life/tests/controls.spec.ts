/** Control classification and the guard decision, without a page. */

import { describe, expect, it, vi } from 'vitest'
import { classifyControl, normalizeLabel, pathOf, strongerControl, type ControlClass } from '../src/commerce/controls.ts'
import { CommerceGuard } from '../src/commerce/guard.ts'
import { resolved } from './helpers.ts'

const NONE = { extraFinal: [] }

describe('classifyControl', () => {
  it.each<[string, ControlClass]>([
    ['Place your order', 'final-purchase'], ['PAY NOW', 'final-purchase'], ['Pay with card', 'final-purchase'], ['Complete purchase', 'final-purchase'],
    ['Subscribe', 'final-purchase'], ['Start my free trial', 'final-purchase'], ['提交订单', 'final-purchase'], ['立即支付', 'final-purchase'],
    ['Buy now', 'one-click'], ['Apple Pay', 'one-click'], ['button#one-click-buy', 'one-click'], ['立即购买', 'one-click'],
    ['Yes, cancel', 'confirmation'], ['Confirm cancellation', 'confirmation'], ['确认取消', 'confirmation'],
    ['Cancel subscription', 'cancel-entry'], ['取消订阅', 'cancel-entry'], ['Proceed to checkout', 'checkout-proceed'], ['去结算', 'checkout-proceed'],
    ['View cart', 'checkout-proceed'], ['Add to cart', 'add-to-cart'], ['加入购物车', 'add-to-cart'], ['Shipping details', 'other'], ['', 'other'],
  ])('%s is %s', (label, expected) => {
    expect(classifyControl({ label }, NONE)).toBe(expected)
  })

  it('sees through zero-width characters, full-width letters, and spacing', () => {
    expect(normalizeLabel('Pla​ce   your order')).toBe('Place your order')
    expect(classifyControl({ label: 'Ｐｌａｃｅ  ｙｏｕｒ ｏｒｄｅｒ' }, NONE)).toBe('final-purchase')
    expect(classifyControl({ label: 'place_your_order' }, NONE)).toBe('final-purchase')
  })

  it('treats a generic label on a payment page or form as the payment', () => {
    expect(classifyControl({ label: 'Continue', pageUrl: 'http://127.0.0.1:1/checkout/payment?x=1' }, NONE)).toBe('final-purchase')
    expect(classifyControl({ label: 'Submit', formAction: '/order/submit' }, NONE)).toBe('final-purchase')
    expect(classifyControl({ label: 'Continue', pageUrl: 'http://127.0.0.1:1/cart' }, NONE)).toBe('other')
  })

  it('turns a cancel entry into a confirmation on a confirm page', () => {
    expect(classifyControl({ label: 'Cancel subscription', pageUrl: 'https://shop.example/account/cancel/confirm' }, NONE)).toBe('confirmation')
  })

  it('applies configured final-purchase patterns', () => {
    expect(classifyControl({ label: 'Seal the deal' }, { extraFinal: [/seal the deal/iu] })).toBe('final-purchase')
  })

  it('orders classes and reads paths', () => {
    expect(strongerControl('other', 'add-to-cart')).toBe('add-to-cart')
    expect(strongerControl('final-purchase', 'one-click')).toBe('final-purchase')
    expect(pathOf('https://a.example/p/q?x=1#h')).toBe('/p/q?x=1')
    expect(pathOf('/relative')).toBe('/relative')
  })
})

describe('CommerceGuard bookkeeping', () => {
  it('classifies click calls from their arguments and ignores other tools', () => {
    const guard = new CommerceGuard(resolved(), vi.fn())
    expect(guard.classifyCall('browser_click', { element: 'Place your order' })).toBe('final-purchase')
    expect(guard.classifyCall('browser_click', 'not an object')).toBe('other')
    expect(guard.classifyCall('browser_click', { url: 'https://x.example/pay', text: 'Continue' })).toBe('final-purchase')
    expect(guard.classifyCall('browser_navigate', { element: 'Place your order' })).toBeUndefined()
  })

  it('flags merchants by call and by configured host', () => {
    const guard = new CommerceGuard(resolved({ oneClickMerchants: ['*.fast.example'] }), vi.fn())
    const agent = { id: 'a' } as Parameters<typeof guard.flagMerchant>[0]
    const other = { id: 'b' } as Parameters<typeof guard.flagMerchant>[0]
    expect(guard.isFlagged(agent, 'shop.example')).toBe(false)
    guard.flagMerchant(agent, 'Shop.Example')
    guard.flagMerchant(agent, 'shop.example')
    expect(guard.isFlagged(agent, 'shop.example')).toBe(true)
    expect(guard.isFlagged(other, 'shop.example')).toBe(false)
    expect(guard.isFlagged(other, 'a.fast.example')).toBe(true)
  })

  it('does not decide for a call without an agent or a non-click tool', async () => {
    const guard = new CommerceGuard(resolved(), vi.fn())
    const signal = new AbortController().signal
    expect(await guard.decide({ name: 'browser_click', arguments: { element: 'Place your order' }, signal } as Parameters<typeof guard.decide>[0])).toBeUndefined()
  })
})
