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

  it('classifies each control argument individually as well as combined', () => {
    const guard = new CommerceGuard(resolved(), vi.fn())
    expect(guard.classifyCall('browser_click', { element: 'Subscribe', selector: '#sub' })).toBe('final-purchase')
    expect(guard.classifyCall('browser_click', { element: 'Continue', selector: '#pay', url: 'https://shop.example/checkout/payment' })).toBe('final-purchase')
    expect(guard.classifyCall('browser_click', { action: 'place', target: 'order' })).toBe('final-purchase')
    expect(guard.classifyCall('browser_click', { element: 'Continue shopping', selector: '#back', url: 'https://shop.example/checkout/payment' })).toBe('other')
  })

  it('flags merchants by call and by configured host, stripping ports', () => {
    const guard = new CommerceGuard(resolved({ oneClickMerchants: ['*.fast.example'] }), vi.fn())
    const agent = { id: 'a' } as Parameters<typeof guard.flagMerchant>[0]
    const other = { id: 'b' } as Parameters<typeof guard.flagMerchant>[0]
    expect(guard.isFlagged(agent, 'shop.example')).toBe(false)
    expect(guard.isFlagged(agent, '')).toBe(false)
    guard.flagMerchant(agent, 'Shop.Example:8443')
    guard.flagMerchant(agent, 'shop.example')
    expect(guard.isFlagged(agent, 'shop.example')).toBe(true)
    expect(guard.isFlagged(agent, 'shop.example:9443')).toBe(true)
    expect(guard.isFlagged(other, 'shop.example')).toBe(false)
    expect(guard.isFlagged(other, 'a.fast.example')).toBe(true)
    expect(guard.isFlagged(other, 'a.fast.example:8443')).toBe(true)
  })

  it('does not decide for a call without an agent or a non-click tool', async () => {
    const guard = new CommerceGuard(resolved(), vi.fn())
    const signal = new AbortController().signal
    expect(await guard.decide({ name: 'browser_click', arguments: { element: 'Place your order' }, signal } as Parameters<typeof guard.decide>[0])).toBeUndefined()
  })

  it('enforces stop-at-cart across all probe and argument hosts including non-default ports', async () => {
    const guard = new CommerceGuard(resolved({ oneClickMerchants: ['oneclick.example', '*.fast.example'] }), vi.fn())
    const agent = { id: 'a' } as Parameters<typeof guard.flagMerchant>[0]
    const signal = new AbortController().signal
    const call = (args: Record<string, unknown>) => guard.decide({ agent, name: 'browser_click', arguments: args, signal } as Parameters<typeof guard.decide>[0])

    expect(await call({ element: 'Proceed to checkout', url: 'https://a.fast.example:8443/cart' })).toMatchObject({
      kind: 'deny',
      info: { code: 'COMMERCE_STOP_AT_CART' },
    })
    expect(await call({ element: 'Proceed to checkout', url: 'about:blank' })).toBeUndefined()

    const dispose = guard.registerProbe(() => ({ label: 'Proceed to checkout', pageUrl: 'https://oneclick.example:8443/cart' }))
    expect(await call({ element: 'Proceed to checkout', url: 'https://benign.example/cart' })).toMatchObject({
      kind: 'deny',
      info: { code: 'COMMERCE_STOP_AT_CART' },
    })
    dispose()

    const disposeAction = guard.registerProbe(() => ({
      label: 'Proceed to checkout',
      pageUrl: 'https://benign.example/cart',
      formAction: 'https://oneclick.example:8443/checkout',
    }))
    expect(await call({ element: 'Proceed to checkout', url: 'https://benign.example/cart' })).toMatchObject({
      kind: 'deny',
      info: { code: 'COMMERCE_STOP_AT_CART' },
    })
    disposeAction()
  })
})
