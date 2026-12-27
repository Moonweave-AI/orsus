import { describe, expect, it } from 'vitest'
import { salvageLog } from '../src/salvage.ts'
import { compressZstdFrame } from '../src/zstd.ts'

const line = (type: string, text: string) => JSON.stringify({ type, data: { message: { content: [{ type: 'text', text }] } } })

describe('salvageLog', () => {
  it('keeps the readable messages around a damaged record', () => {
    const log = [line('user/message', 'question'), '{"type":', line('assistant/message', 'answer'), ''].join('\n')
    expect(salvageLog(Buffer.from(log), false)).toEqual({
      messages: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer' }], unreadableRecords: 1,
    })
  })

  it('reads the frames before a truncated one', async () => {
    const whole = await compressZstdFrame(`${line('user/message', 'kept')}\n`)
    const torn = (await compressZstdFrame(`${line('user/message', 'lost')}\n`)).subarray(0, 8)
    expect(salvageLog(Buffer.concat([whole, torn]), true)).toEqual({
      messages: [{ role: 'user', text: 'kept' }], unreadableRecords: 1,
    })
  })

  it('recovers leading frames before a corrupt frame magic tail and ignores a UTF-8 BOM', async () => {
    const first = await compressZstdFrame(`${line('user/message', 'first')}\n`)
    const second = await compressZstdFrame(`${line('assistant/message', 'second')}\n`)
    const zeroTail = Buffer.alloc(32, 0)
    expect(salvageLog(Buffer.concat([first, second, zeroTail]), true)).toEqual({
      messages: [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'second' }],
      unreadableRecords: 1,
    })

    const bomLog = `\uFEFF${line('user/message', 'bom-question')}\n`
    expect(salvageLog(Buffer.from(bomLog, 'utf8'), false)).toEqual({
      messages: [{ role: 'user', text: 'bom-question' }],
      unreadableRecords: 0,
    })
  })
})
