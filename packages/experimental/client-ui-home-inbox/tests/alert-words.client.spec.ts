/** A failed automation run's alert is read in the reader's language. */
import { expect, it } from 'vitest'
import { alertReasonsZh, alertText } from '../src/alert-words.ts'

const t = (key: keyof typeof alertReasonsZh) => alertReasonsZh[key]

it('words codes and the fixed sentences of the engine, and keeps other explanations', () => {
  expect(alertText(t, 'ask-resident: the agent finished, but the page got nothing new')).toBe(alertReasonsZh['alert.reason.page-not-written'])
  expect(alertText(t, 'the authorizer no longer has access\nnotify: daily-cap'))
    .toBe(`${alertReasonsZh['alert.reason.no-access']}\n${alertReasonsZh['alert.reason.daily-cap']}`)
  expect(alertText(t, 'http: remote refused')).toBe('http: remote refused')
})
