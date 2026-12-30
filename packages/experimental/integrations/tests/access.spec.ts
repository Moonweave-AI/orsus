import { describe, expect, it } from 'vitest'
import { mayUse, ownerOf, sessionMember, type Directory } from '../src/access.ts'
import type { ConnectionRow } from '../src/internal.ts'
import type { ConnectionId } from '../src/types.ts'

const directory = (extra: Partial<Directory> = {}): Directory => ({
  people: () => [{ id: 'ada', role: 'owner' }, { id: 'bo', role: 'member' }],
  starter: () => undefined,
  residentSpace: () => undefined,
  boundOwner: () => undefined,
  sessionSpace: () => undefined,
  ...extra,
})

const row = (extra: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: 'c-1' as ConnectionId,
  app: 'wechat',
  label: 'WeChat',
  account: 'wx-1',
  baseUrl: 'http://127.0.0.1:9000',
  spaceId: 's1',
  ownerId: 'ada',
  access: 'member',
  method: 'token',
  status: 'ready',
  rules: {},
  watch: false,
  createdAt: 1,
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

describe('mayUse for adopted local-owner connections', () => {
  it('allows an active member of the same Space to use a local-owner-<spaceId> connection, and denies other Spaces', () => {
    const localConn = row({ ownerId: 'local-owner-s1', spaceId: 's1', access: 'member' })
    expect(mayUse(localConn, { member: 'account-u1', spaceId: 's1' })).toBe(true)
    expect(mayUse(localConn, { member: 'account-u1', spaceId: 's2' })).toBe(false)
    expect(mayUse(row({ ownerId: 'other-user', spaceId: 's1', access: 'member' }), { member: 'account-u1', spaceId: 's1' })).toBe(false)
  })
})

describe('ownerOf with multiple owners', () => {
  it('selects the active authenticated account owner when identifiable, else hostMember, else deterministically owners[0]', () => {
    const multiOwner = (extra: Partial<Directory> = {}): Directory => directory({
      people: () => [
        { id: 'local-owner-s1', role: 'owner' },
        { id: 'account-u1', role: 'owner' },
        { id: 'bo', role: 'member' },
      ],
      ...extra,
    })

    expect(ownerOf(multiOwner({ activeAccount: () => 'account-u1' }), 's1')).toBe('account-u1')
    expect(ownerOf(multiOwner({ boundOwner: () => 'local-owner-s1', activeAccount: () => 'account-u1' }), 's1')).toBe('account-u1')
    expect(ownerOf(multiOwner({ hostMember: () => 'account-u1' }), 's1')).toBe('account-u1')
    expect(ownerOf(multiOwner(), 's1')).toBe('local-owner-s1')
    expect(ownerOf(directory({ people: () => [{ id: 'bo', role: 'member' }] }), 's1')).toBeUndefined()
  })
})
