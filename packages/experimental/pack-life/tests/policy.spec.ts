/** The browser profile stores no payment method. */

import { describe, expect, it } from 'vitest'
import { PROFILE_POLICY } from '@moonweaveai/cantilune-experimental-browser-use-env'
import { assertNoStoredPayment, PAYMENT_POLICY_KEYS } from '../src/commerce/policy.ts'
import { COMMERCE_STAGING_SKILL, loadBundledSkill } from '../src/commerce/skill.ts'

describe('payment policy', () => {
  it('holds in the managed browser profile policy', () => {
    for (const key of PAYMENT_POLICY_KEYS) expect(PROFILE_POLICY[key]).toBe(false)
    expect(() => { assertNoStoredPayment(PROFILE_POLICY) }).not.toThrow()
  })

  it('names every policy that is missing or on', () => {
    expect(() => { assertNoStoredPayment({ ...PROFILE_POLICY, AutofillCreditCardEnabled: true, PaymentMethodQueryEnabled: 1 }) })
      .toThrow(expect.objectContaining({ code: 'COMMERCE_PAYMENT_POLICY', message: expect.stringContaining('AutofillCreditCardEnabled, PaymentMethodQueryEnabled') as string }))
    expect(() => { assertNoStoredPayment({}) }).toThrow(expect.objectContaining({ code: 'COMMERCE_PAYMENT_POLICY' }))
  })
})

describe('bundled skill', () => {
  it('loads the commerce staging skill', () => {
    const skill = loadBundledSkill(new URL('../skills/commerce-staging/SKILL.md', import.meta.url))
    expect(skill).toMatchObject({ name: COMMERCE_STAGING_SKILL, source: 'bundled' })
    expect(skill.content).toContain('commerce_checkout')
  })

  it('rejects a missing file and a file without front matter', () => {
    expect(() => loadBundledSkill(new URL('./missing.md', import.meta.url))).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG', cause: expect.any(Error) as Error }))
    expect(() => loadBundledSkill(new URL('./fixtures/receipt.txt', import.meta.url))).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG' }))
  })
})
