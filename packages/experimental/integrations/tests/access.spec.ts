import { describe, expect, it } from 'vitest'
import { sessionMember, type Directory } from '../src/access.ts'

const directory = (extra: Partial<Directory> = {}): Directory => ({
  people: () => [{ id: 'ada', role: 'owner' }, { id: 'bo', role: 'member' }],
  starter: () => undefined,
  residentSpace: () => undefined,
  boundOwner: () => undefined,
  sessionSpace: () => undefined,
  ...extra,
})

describe('the member of a Session without a record', () => {
  it('is the member of this Host, when that member is a person of the Space', () => {
    expect(sessionMember(directory({ hostMember: () => 'ada' }), 'space', 'session')).toBe('ada')
    expect(sessionMember(directory({ hostMember: () => 'stranger' }), 'space', 'session')).toBeUndefined()
    expect(sessionMember(directory(), 'space', 'session')).toBeUndefined()
  })

  it('stays the recorded starter when there is one', () => {
    expect(sessionMember(directory({ hostMember: () => 'ada', starter: () => 'bo' }), 'space', 'session')).toBe('bo')
  })
})
