/** A Host-written request renders in the reader's language; other messages keep their text. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/messages/locales.ts'
import { failureText } from '../src/messages/failure.ts'
import { messageText, stepSummaryText, turnNoticeCause, turnNoticeText } from '../src/messages/notice.ts'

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
    const zAuth = turnNoticeText(z, 'Unable to reply: 401 bad key')
    expect(zAuth).not.toContain('401 bad key')
    expect(zAuth).toContain('密钥')
    const enAuth = turnNoticeText(t, 'Unable to reply: 401 bad key')
    expect(enAuth).not.toContain('401 bad key')
    expect(enAuth.toLowerCase()).toContain('key')
    const zCtx = turnNoticeText(z, 'Unable to reply: 400: {"message":"This model\'s maximum context length is 128000"}')
    expect(zCtx).not.toContain('400:')
    expect(zCtx).not.toContain('{')
    expect(zCtx).toContain('太长')
    const enCtx = turnNoticeText(t, 'Unable to reply: 400: {"message":"This model\'s maximum context length is 128000"}')
    expect(enCtx).not.toContain('400:')
    expect(enCtx).not.toContain('{')
    expect(enCtx.toLowerCase()).toContain('too long')
    expect(turnNoticeText(z, 'Unable to reply: The model service cannot be reached. (TRANSPORT)')).toBe('无法回复：连不上模型服务。请检查网络或代理，然后点“继续”。')
    expect(turnNoticeText(t, 'Unable to reply: The model service cannot be reached. (TRANSPORT)')).not.toContain('(TRANSPORT)')
    expect(turnNoticeText(t, 'Unable to reply: The model account has no balance left. (QUOTA)')).toContain('no balance left')
    expect(turnNoticeText(t, 'Unable to reply: The model account has no balance left. (QUOTA)')).not.toContain('(QUOTA)')
  })

  it('keeps the error itself, with keys masked, for the details a person can open', () => {
    expect(turnNoticeCause('Unable to reply: 401 bad key sk-abcdef0123456789')).toBe('401 bad key •••')
    expect(turnNoticeCause('Unable to reply: proxy http://me:pw@127.0.0.1:7890 refused Authorization: Bearer abc.def-123456'))
      .toBe('proxy http://•••@127.0.0.1:7890 refused Authorization: •••')
    expect(turnNoticeCause('Completed bash: Error: no such file')).toContain('no such file')
    expect(turnNoticeCause('Completed bash: ok')).toBeUndefined()
  })

  it('leaves an ordinary reply alone', () => {
    expect(turnNoticeText(t, 'constructor')).toBe('constructor')
    expect(turnNoticeText(t, 'The reply was cancelled before completion.')).toBe('The reply was cancelled before completion.')
  })
})

describe('a recorded step summary', () => {
  it('reads in the reader\'s language and leaves other replies alone', () => {
    const z = makeTranslate(zh)
    const failedStep = turnNoticeText(z, 'Completed bash: Error: no such file')
    expect(failedStep).not.toContain('no such file')
    expect(failedStep).toContain('失败')
    expect(turnNoticeText(z, 'Completed bash: ok')).not.toContain('Completed')
    expect(turnNoticeText(z, 'Presented deliverables: a.md')).toBe('已交付：a.md')
    expect(stepSummaryText(z, 'bash: three files', 'bash')).not.toContain('bash:')
    expect(turnNoticeText(z, 'Note: this is my reply')).toBe('Note: this is my reply')
    expect(failureText(z, { ok: false, status: 'invalid', reason: { key: 'collab.too-many-agents', params: { max: 4 } } } as never))
      .toContain('最多点名 4 个')
  })
})
