import { describe, expect, it } from 'vitest'
import { DEFAULT_DB_SCHEMA } from '../src/db-columns.ts'

describe('DEFAULT_DB_SCHEMA', () => {
  it('starts a new database with only an unlocked Name column', () => {
    expect(DEFAULT_DB_SCHEMA).toEqual([{ id: 'name', name: 'Name', type: 'text', show: true }])
    expect(DEFAULT_DB_SCHEMA.some(column => column.locked === true)).toBe(false)
  })
})
