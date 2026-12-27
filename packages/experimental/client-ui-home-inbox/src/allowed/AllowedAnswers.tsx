/** Settings list of what a person allowed "from now on", with a way to take each one back. */

import { useEffect } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { LastingAnswerView } from '@moonweaveai/orsus-experimental-autonomy/allowance-types'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type {} from './locales.ts'
import type { AllowedAnswersStore } from './store.ts'
import css from './AllowedAnswers.module.css'

/** Registration-side share. */
export interface AllowedAnswersInjected {
  hooks: {
    /** The list, bound as useAnswers. */
    answers: AllowedAnswersStore['state']
  }
  /** Read the list again. */
  load: AllowedAnswersStore['load']
  /** Take one answer back. */
  remove: AllowedAnswersStore['remove']
  /** Language tag that names the calls and formats dates. */
  language: () => string
}

/** Full component props. */
export type AllowedAnswersProps =
  PropsRuntime<'settings.general.item'> & PropsLocale<'allowed-answers'> & InjectFace<AllowedAnswersInjected>

function textOf(answer: LastingAnswerView, language: string): string {
  return answer.text[language] ?? answer.text[language.replace(/-.*$/u, '')] ?? answer.text['en'] ?? ''
}

/**
 * Render the list.
 * @param props - composed slot props.
 * @returns the list, or null for a member who may not manage answers.
 */
export function AllowedAnswers({ useAnswers, load, remove, language, t }: AllowedAnswersProps) {
  const state = useAnswers(value => value)
  useEffect(() => { void load() }, [load])
  if (state.status === 'hidden') return null
  const tag = language()
  return (
    <div className={css.block} data-allowed-answers="">
      <div className={css.title}>{t('title')}</div>
      <div className={css.desc}>{t('description')}</div>
      {state.answers.length > 0 && (
        <ul className={css.list}>
          {state.answers.map((answer) => {
            const what = textOf(answer, tag)
            return (
              <li key={answer.id} className={css.item}>
                <div className={css.text}>
                  <div className={css.what}>{what}</div>
                  <div className={css.where}>
                    {answer.kind === 'agent' ? t('forAgent', { name: answer.place }) : t('forFolder', { path: answer.place })}
                    {' · '}
                    {t('since', { date: new Date(answer.createdAt).toLocaleDateString(tag) })}
                  </div>
                </div>
                <Button size="sm" variant="ghost" disabled={state.removing !== undefined} aria-label={t('removeAria', { what })}
                  onClick={() => { void remove(answer) }}>{t('remove')}</Button>
              </li>
            )
          })}
        </ul>
      )}
      <div className={css.status} role="status">
        {state.status === 'loading' && t('loading')}
        {state.status === 'failed' && <>{t('failed')}<Button size="sm" variant="ghost" onClick={() => { void load() }}>{t('retry')}</Button></>}
        {state.status === 'ready' && (state.notice === undefined ? state.answers.length === 0 && t('empty') : t(state.notice))}
      </div>
    </div>
  )
}
