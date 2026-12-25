/** Display fields of a remembered fact whose statement carries a reference. */
import { describe, expect, it } from 'vitest'
import { cleanFactFields, formatCleanMemoryText, isOpaqueIdentifier } from '../src/text-sanitize.ts'

const linked = { statement: 'See [Release checklist](orsus://task/t-1).', entities: [] }

describe('reference metadata of a remembered fact', () => {
  it('keeps what was already recorded and fills only what is missing', () => {
    expect(cleanFactFields({ ...linked, metadata: { refKind: 'page' } }).metadata)
      .toEqual({ refKind: 'page', refLabel: 'Release checklist' })
    expect(cleanFactFields({ ...linked, metadata: { refLabel: 'Kept' } }).metadata)
      .toEqual({ refKind: 'task', refLabel: 'Kept' })
    const both = { refKind: 'page', refLabel: 'Kept' }
    expect(cleanFactFields({ ...linked, metadata: both }).metadata).toBe(both)
  })

  it('records only the kind for a bare reference', () => {
    expect(cleanFactFields({ statement: 'See orsus://task/t-1 today.', entities: [] }).metadata).toEqual({ refKind: 'task' })
  })
})

describe('text around removed ids', () => {
  const id = '794612b8-7edb-4cd6-9e80-bbe64ef5eaea'

  it('leaves text without ids as written', () => {
    for (const text of [
      'login() in auth/client.ts waits 8 seconds.', 'Never commit .env, .npmrc or keys', '-5 °C is the limit,', '- one, two, ...',
    ]) expect(formatCleanMemoryText(text)).toBe(text)
  })

  it('closes the gap a removed id leaves', () => {
    expect(formatCleanMemoryText(`Tests pass (${id}), see run() and the .env file`)).toBe('Tests pass, see run() and the .env file')
    expect(formatCleanMemoryText(`Tests pass (task: taskId=deadbeef, ${id}).`)).toBe('Tests pass (task:).')
    expect(formatCleanMemoryText(`Ship it, ${id}, orsus://task/t-1.`)).toBe('Ship it.')
    expect(formatCleanMemoryText(`${id}: ship ${id} today ${id} !`)).toBe('ship today !')
    expect(formatCleanMemoryText('见 orsus://task/t-1，今天完成')).toBe('见，今天完成')
    expect(formatCleanMemoryText(id)).toBe('')
  })
})

describe('record ids', () => {
  it('recognizes an id with the marks of the memory engine and keeps a readable name', () => {
    expect(['O:obs_f05a1b2c3d4e#1', 'F:0123456789abcdef0123:v2#3', 'obs_f05a1b2c3d4e'].map(isOpaqueIdentifier)).toEqual([true, true, true])
    expect(['Release checklist', 'Plan: v2 #3', 'guides/setup.md#2'].map(isOpaqueIdentifier)).toEqual([false, false, false])
  })
})
