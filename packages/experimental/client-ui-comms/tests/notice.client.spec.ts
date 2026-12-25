/** A Host-written request renders in the reader's language; other messages keep their text. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/messages/locales.ts'
import { messageText } from '../src/messages/notice.ts'

const t = makeTranslate(en)

describe('message text', () => {
  it('keeps the stored text of a message without a notice', () => {
    expect(messageText(t, { text: 'hello' })).toBe('hello')
  })

  it('writes a wave request and its finished slices from the dictionaries', () => {
    const slices = [{ who: 'Ada', summary: 'done' }, { who: 'Bo', summary: '', state: 'failed' as const }]
    expect(messageText(t, { text: 'stored', notice: { verb: 'waveReview', actor: 'Mira', title: 'Ada, Bo', slices } }))
      .toBe('@Mira Review findings from Ada, Bo and confirm next steps.\n\nCompleted slices:\n- Ada: done\n- Bo (failed): failed')
    expect(messageText(t, { text: 'stored', notice: { verb: 'waveGate', actor: 'Mira', title: 'ship' } }))
      .toBe('@Mira Please review and confirm before proceeding: ship')
    expect(messageText(makeTranslate(zh), { text: 'stored', notice: { verb: 'waveRequest', actor: 'Mira', title: '选日期' } }))
      .toBe('@Mira 选日期')
  })
})
