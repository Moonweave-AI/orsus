/** The application consent question reads in the person's language while the answered labels stay the asker's. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import type { AskUserQuestionItem } from '@moonweaveai/orsus-user-questions/types'
import { questionCopy } from '../src/client/app-access.ts'
import { en, zh } from '../src/client/locales.ts'

const item: AskUserQuestionItem = {
  id: 'cua-app-access', question: 'Allow Computer Use to launch if needed, read, capture, and control Editor?', detail: 'Application: /usr/bin/editor',
  intent: { kind: 'app-access', app: 'Editor', path: '/usr/bin/editor', allApps: true, delegate: 'Fill the form' },
}

describe('application consent wording', () => {
  it('words the question, detail and options in Chinese', () => {
    const copy = questionCopy(item, makeTranslate(zh, commonZh))
    expect(copy.question).toContain('委派的智能体“Fill the form”')
    expect(copy.detail).toContain('应用位置：`/usr/bin/editor`')
    expect(copy.detail).toContain('本轮允许所有应用')
    expect(copy.detail).toContain('已允许控制的应用')
    expect(['Allow for this task', 'Deny', 'Allow all apps this turn', 'Always allow'].map(copy.option))
      .toEqual(['仅本次任务允许', '拒绝', '本轮允许所有应用', '始终允许'])
  })

  it('leaves out all-app copy when it is not offered, and every other question as asked', () => {
    const own = questionCopy({ ...item, intent: { kind: 'app-access', app: 'Editor', path: '/usr/bin/editor', allApps: false } }, makeTranslate(en, commonEn))
    expect(own.question).toBe('Allow Computer Use to launch if needed, read, capture, and control Editor?')
    expect(own.detail).not.toContain('all apps')
    const other = questionCopy({ id: 'q', question: 'Which one?', detail: 'd' }, makeTranslate(zh, commonZh))
    expect(other).toMatchObject({ question: 'Which one?', detail: 'd' })
    expect(other.option('Deny')).toBe('Deny')
  })
})
