/** V02 persistence schema check verifying 64-hex SHA-256 v1 avatar refs survive validation past 32 chars. */
import { describe, expect, it } from 'vitest'
import { profileSchema } from '../src/schema.ts'

describe('V02 avatar persistence schema', () => {
  it('accepts v1 assetId + 64-hex SHA-256 refs longer than 32 chars and legacy short specs, while rejecting >256 chars', () => {
    const spaceId = 'space-v02'
    const ref = `v1:custom_pack-01:${'a'.repeat(64)}:emerald`
    expect(ref.length).toBeGreaterThan(32)
    expect(profileSchema.parse({ spaceId, avatar: ref }).avatar).toBe(ref)
    expect(profileSchema.parse({ spaceId, avatar: 'crown:coral' }).avatar).toBe('crown:coral')
    expect(() => profileSchema.parse({ spaceId, avatar: 'x'.repeat(257) })).toThrow()
  })
})
