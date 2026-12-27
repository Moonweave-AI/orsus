import { describe, expect, it } from 'vitest'
import { ranUnprotected } from '../src/client/tool/components/SecretReadNotice.tsx'

const result = (secretReadProtection?: string) => ({
  event: { type: 'tool/result', data: { meta: secretReadProtection === undefined ? {} : { secretReadProtection } } },
})

describe('ranUnprotected', () => {
  it('is true only once a command of the Session ran without the protection', () => {
    expect(ranUnprotected([result()] as never)).toBe(false)
    expect(ranUnprotected([result(), result('absent'), result('absent')] as never)).toBe(true)
  })
})
