import { describe, expect, it } from 'vitest'
import { resolveEntityRefAmong } from '../src/ref-resolution.ts'
import { EntityId, type EntitySummary, type WorkspaceEntity } from '../src/types.ts'

const entities: WorkspaceEntity[] = ['alpha', 'alpine', 'beta'].map(name => ({ id: EntityId(`id-${name}`), rev: 1 }))
const summarize = (entity: WorkspaceEntity): EntitySummary => ({ title: entity.id.slice('id-'.length), icon: 'thing', href: `orsus://thing/${entity.id}` })
const resolve = (query: string, options?: Parameters<typeof resolveEntityRefAmong>[4]) => resolveEntityRefAmong('thing', entities, summarize, query, options)
const exact = (name: string) => ({ status: 'exact', id: `id-${name}` })

describe('resolveEntityRefAmong', () => {
  it('matches an id, a kind URI, a title, and a unique part of a title', () => {
    expect(resolve('id-beta')).toMatchObject(exact('beta'))
    expect(resolve('orsus://thing/id-beta')).toMatchObject(exact('beta'))
    expect(resolve('dsh://thing/%')).toEqual({ status: 'none' })
    expect(resolve('ALPHA')).toMatchObject(exact('alpha'))
    expect(resolve('bet')).toMatchObject(exact('beta'))
  })

  it('lists ambiguous candidates and refuses a blank or unknown query', () => {
    expect(resolve('alp')).toMatchObject({ status: 'ambiguous', candidates: [{ id: 'id-alpha' }, { id: 'id-alpine' }] })
    expect(resolve('  ')).toEqual({ status: 'none' })
    expect(resolve('gamma')).toEqual({ status: 'none' })
  })

  it('takes other URI kinds, a leading @, and extra keys only when the kind asks', () => {
    expect(resolve('@beta')).toEqual({ status: 'none' })
    expect(resolve('@beta', { stripAt: true })).toMatchObject(exact('beta'))
    expect(resolve('orsus://other/id-beta', { altKinds: ['other'] })).toMatchObject(exact('beta'))
    const extraKeys = (entity: WorkspaceEntity): string[] => entity.id === EntityId('id-beta') ? ['session-77'] : []
    expect(resolve('session-77', { extraKeys })).toMatchObject(exact('beta'))
    expect(resolve('SESSION-77', { extraKeys })).toMatchObject(exact('beta'))
    expect(resolve('sion-7', { extraKeys })).toEqual({ status: 'none' })
    expect(resolve('sion-7', { extraKeys, partialExtraKeys: true })).toMatchObject(exact('beta'))
  })
})
