/** A Host-written request renders in the reader's language; other messages keep their text. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/messages/locales.ts'
import { failureText } from '../src/messages/failure.ts'
import { messageText, stepSummaryText, turnNoticeText } from '../src/messages/notice.ts'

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

describe('the line for a turn that ended early', () => {
  it('reads in the reader\'s language and says what to do', () => {
    const z = makeTranslate(zh)
    expect(turnNoticeText(z, 'Reply was cancelled before completion.')).toBe(zh['turnNotice.cancelled'])
    expect(turnNoticeText(z, 'Reply was interrupted before completion.')).toBe(zh['turnNotice.interrupted'])
    expect(turnNoticeText(z, 'Stopped after reaching the maximum number of steps before finishing the reply.'))
      .toBe(zh['turnNotice.stepLimit'])
    expect(turnNoticeText(z, 'Unable to reply: 401 bad key')).toContain('无法回复（401 bad key）')
    expect(turnNoticeText(t, 'Unable to reply: 401 bad key')).toContain('Could not reply (401 bad key).')
  })

  it('leaves an ordinary reply alone', () => {
    expect(turnNoticeText(t, 'constructor')).toBe('constructor')
    expect(turnNoticeText(t, 'The reply was cancelled before completion.')).toBe('The reply was cancelled before completion.')
  })
})

describe('a recorded step summary', () => {
  it('reads in the reader\'s language and leaves other replies alone', () => {
    const z = makeTranslate(zh)
    expect(turnNoticeText(z, 'Completed bash: Error: no such file')).toMatch(/出错：no such file$/u)
    expect(turnNoticeText(z, 'Completed bash: ok')).not.toContain('Completed')
    expect(turnNoticeText(z, 'Presented deliverables: a.md')).toBe('已交付：a.md')
    expect(stepSummaryText(z, 'bash: three files', 'bash')).not.toContain('bash:')
    expect(turnNoticeText(z, 'Note: this is my reply')).toBe('Note: this is my reply')
    expect(failureText(z, { ok: false, status: 'invalid', reason: { key: 'collab.too-many-agents', params: { max: 4 } } } as never))
      .toContain('最多点名 4 个')
  })
})
