/** Wording of an application consent question in the reader's language. The answered values stay the asker's labels. */

import type { AskUserQuestionItem } from '@moonweaveai/orsus-user-questions/types'
import type { QuestionComposerProps } from './contract/slots.ts'
import type { QuestionKey } from './locales.ts'

/** Stable option labels of the consent question and the copy shown for each. */
const OPTION_KEYS: ReadonlyMap<string, QuestionKey> = new Map([
  ['Allow for this task', 'appAccess.option.task'],
  ['Deny', 'appAccess.option.deny'],
  ['Allow all apps this turn', 'appAccess.option.turn'],
  ['Always allow', 'appAccess.option.always'],
])

/**
 * Translate what a question shows.
 * @param item - the asked question.
 * @param t - the question namespace translator.
 * @returns the question, detail and option captions to show; other questions keep their own text.
 */
export function questionCopy(item: AskUserQuestionItem, t: QuestionComposerProps['t']): {
  question: string
  detail: string | undefined
  option: (label: string) => string
} {
  const intent = item.intent
  if (intent?.kind !== 'app-access') return { question: item.question, detail: item.detail, option: label => label }
  return {
    question: intent.delegate === undefined
      ? t('appAccess.question', { app: intent.app })
      : t('appAccess.delegateQuestion', { app: intent.app, delegate: intent.delegate }),
    detail: [
      t('appAccess.path', { path: `\`${intent.path}\`` }),
      t('appAccess.task'),
      ...(intent.allApps ? [t('appAccess.allApps')] : []),
      t('appAccess.checks'),
    ].join('\n\n'),
    option: (label) => {
      const key = OPTION_KEYS.get(label)
      return key === undefined ? label : t(key)
    },
  }
}
