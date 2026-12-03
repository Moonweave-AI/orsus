/** Input trust of duty triggers: only an explicit `verified` or an unlabeled workspace trigger verifies. */

import { describe, expect, it } from 'vitest'
import { createUserMessage, type MessageSource } from '@moonweaveai/dsh-llm'
import { inputTrustOf } from '../src/input-trust.ts'

function trigger(fields: Record<string, string | undefined>) {
  const source: MessageSource = { kind: 'duty-trigger', dutyId: 'd', eventId: 'e', source: 'schedule', ...fields } as MessageSource
  return createUserMessage({ source, content: [{ type: 'text', text: 'run' }] })
}

describe('inputTrustOf duty triggers', () => {
  it.each([
    ['internal', { trust: 'internal' }, 'internal'],
    ['verified', { trust: 'verified' }, 'verified'],
    ['unlabeled workspace trigger', {}, 'verified'],
    ['untrusted', { trust: 'untrusted' }, 'untrusted'],
    ['internal from an external source', { trust: 'internal', source: 'webhook:github' }, 'untrusted'],
    ['verified from an external source', { trust: 'verified', source: 'webhook:github' }, 'verified'],
  ] as const)('maps a %s trigger to %s', (_label, fields, expected) => {
    expect(inputTrustOf(trigger(fields))).toBe(expected)
  })
})
