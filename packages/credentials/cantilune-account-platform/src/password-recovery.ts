/** Email verification codes used for password recovery. */
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'

/** Lifetime and resend delay of a password reset challenge, in milliseconds. */
export const resetPolicy = { lifetime: 600_000, cooldown: 60_000 } as const

/** Create an unguessable, copyable code. Only its digest belongs in persistent storage.
 * @returns the code to deliver privately.
 */
export function newResetCode(): string { return randomUUID().replaceAll('-', '') }

/** Digest a case-insensitive hex recovery code.
 * @param code - code entered by the user.
 * @returns a stable lookup key that cannot be redeemed as a code.
 */
export async function resetDigest(code: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.trim().toLowerCase()))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Deliver a verification code using the deployment's transactional email account.
 * @param key - private sending credential.
 * @param from - verified sender address.
 * @param email - normalized recipient.
 * @param code - single-use recovery code.
 */
export async function sendResetMail(key: string, from: string, email: string, code: string): Promise<void> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [email], subject: 'Cantilune password reset / 重置密码',
      text: 'Paste this code into Cantilune within 10 minutes. 请在十分钟内将此验证码粘贴到 Cantilune。\n\n' + code }),
  })
  if (!response.ok) throw new Error('Password recovery mail could not be delivered.')
}
