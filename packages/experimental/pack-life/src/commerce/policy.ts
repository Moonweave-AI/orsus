/**
 * The payment guarantee of the commerce pack: the agent browser profile stores no payment method.
 * @module @moonweaveai/cantilune-experimental-pack-life/commerce/policy
 */

import { PackLifeError } from '../errors.ts'

/** Chromium policies that must be off so that no card, payment address, or payment method query exists in the profile. */
export const PAYMENT_POLICY_KEYS = ['AutofillCreditCardEnabled', 'AutofillAddressEnabled', 'PaymentMethodQueryEnabled'] as const

/**
 * Check that a managed browser profile policy disables every payment-related feature.
 * @param policy - the profile policy the browser runtime requires.
 * @throws PackLifeError `COMMERCE_PAYMENT_POLICY` naming each policy that is missing or not `false`.
 */
export function assertNoStoredPayment(policy: Readonly<Record<string, boolean | number>>): void {
  const weak = PAYMENT_POLICY_KEYS.filter(key => policy[key] !== false)
  if (weak.length > 0) {
    throw new PackLifeError(
      `The browser profile policy must disable ${weak.join(', ')}; commerce staging works only where no payment method can be stored.`,
      'COMMERCE_PAYMENT_POLICY',
    )
  }
}
