/** What a poll of several chats reports as new, and what it must never report again. */
import { describe, expect, it } from 'vitest'
import { watchPosition } from '../src/apps/watch-position.ts'

/** One read: the messages of each chat with their times, and which of them are reported. */
const read = (cursor: string | undefined, chats: Readonly<Record<string, readonly number[]>>) => {
  const position = watchPosition(cursor, '*')
  const reported = Object.entries(chats).flatMap(([chat, times]) => times.filter(at => position.isNew(chat, `${chat}/${at}`, at)).map(at => `${chat}/${at}`))
  return { reported, cursor: position.cursor() }
}
const range = (from: number, count: number): readonly number[] => Array.from({ length: count }, (_, index) => from + index)
const minute = 60_000

describe('the position of a watch', () => {
  it('reports nothing on the first read and each later message once', () => {
    const first = read(undefined, { a: [1 * minute, 2 * minute] })
    expect(first.reported).toEqual([])
    const second = read(first.cursor, { a: [1 * minute, 2 * minute, 3 * minute] })
    expect(second.reported).toEqual([`a/${3 * minute}`])
    expect(read(second.cursor, { a: [1 * minute, 2 * minute, 3 * minute] }).reported).toEqual([])
  })

  it('never repeats the history of many long chats', () => {
    const chats = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`chat-${index}`, range(index * 60 * minute, 50)]))
    let { cursor } = read(undefined, chats)
    for (let round = 0; round < 3; round += 1) {
      const next = read(cursor, chats)
      expect(next.reported).toEqual([])
      cursor = next.cursor
    }
  })

  it('reports of a chat that appears later only what was written after the watch began', () => {
    const first = read(undefined, { a: [100 * minute] })
    expect(read(first.cursor, { a: [100 * minute], b: [10 * minute, 99 * minute, 101 * minute] }).reported).toEqual([`b/${101 * minute}`])
  })

  it('reports a message that arrives a little after a newer one', () => {
    const first = read(undefined, { a: [100 * minute] })
    const second = read(first.cursor, { a: [100 * minute, 105 * minute] })
    expect(read(second.cursor, { a: [100 * minute, 104 * minute, 105 * minute] }).reported).toEqual([`a/${104 * minute}`])
  })

  it('continues a position that knows message keys only, and starts anew for other chats or an unreadable cursor', () => {
    expect(read(JSON.stringify({ chat: '*', keys: ['a/1'] }), { a: [1, 2] }).reported).toEqual(['a/2'])
    expect(read(JSON.stringify({ chat: 'b', keys: ['b/1'] }), { a: [1, 2] }).reported).toEqual([])
    expect(read('not json', { a: [1, 2] }).reported).toEqual([])
  })

  it('keeps the digest of the directory when a read did not get it', () => {
    const first = watchPosition(undefined, '*').cursor('d1')
    expect(watchPosition(watchPosition(first, '*').cursor(), '*').dirDigest).toBe('d1')
  })
})
