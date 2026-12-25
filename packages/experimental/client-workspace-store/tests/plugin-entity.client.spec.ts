import { describe, expect, it } from 'vitest'
import { readPluginEntity } from '../src/client/plugin-entity.ts'
import type { EntityBase } from '../src/client/types.ts'

const entity = (fields: Record<string, unknown>): EntityBase => ({ id: 'p1', rev: 1, ...fields }) as EntityBase

describe('readPluginEntity', () => {
  it('keeps each field of the expected type', () => {
    expect(readPluginEntity(entity({
      name: 'Mail', titleLocalized: { en: 'Mail', zh: 5 }, kind: 'connector', installed: true, on: false, grantable: true,
      grantLevels: ['read', 'admin', 'write'],
    }))).toEqual({
      id: 'p1', name: 'Mail', titleLocalized: { en: 'Mail' }, kind: 'connector', installed: true, on: false, grantable: true,
      grantLevels: ['read', 'write'],
    })
  })

  it('keeps the Chinese title of a plugin', () => {
    expect(readPluginEntity(entity({ titleLocalized: { zh: '邮件' } }))).toStrictEqual({ id: 'p1', name: 'p1', titleLocalized: { zh: '邮件' } })
  })

  it('names the entity by its id and drops values of another type', () => {
    expect(readPluginEntity(entity({
      name: ' ', titleLocalized: {}, kind: 'theme', installed: 'yes', on: 1, grantable: 'no', grantLevels: ['admin'],
    }))).toStrictEqual({ id: 'p1', name: 'p1' })
    expect(readPluginEntity(entity({ titleLocalized: null, grantLevels: 'read' }))).toStrictEqual({ id: 'p1', name: 'p1' })
  })
})
