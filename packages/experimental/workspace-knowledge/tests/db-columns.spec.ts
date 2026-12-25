import { describe, expect, it } from 'vitest'
import { DEFAULT_DB_SCHEMA } from '../src/db-columns.ts'

describe('DEFAULT_DB_SCHEMA', () => {
  it('locks the Name column and names each column once', () => {
    expect(DEFAULT_DB_SCHEMA[0]).toMatchObject({ id: 'name', locked: true })
    expect(new Set(DEFAULT_DB_SCHEMA.map(column => column.id)).size).toBe(DEFAULT_DB_SCHEMA.length)
  })
})
