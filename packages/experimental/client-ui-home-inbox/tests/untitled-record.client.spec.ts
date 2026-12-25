/** A Session without a title is named in the reader's language. */
import { expect, it } from 'vitest'
import { en, zh } from '../src/inbox/locales.ts'
import { activityTitle, type InboxTranslate } from '../src/inbox/model.ts'

const translate = (dictionary: Record<string, string>): InboxTranslate => (key, params) =>
  Object.entries(params ?? {}).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, String(value)), dictionary[key] ?? key)

it.each([en, zh])('words an empty title', (dictionary) => {
  const title = activityTitle({ verb: 'accessRequested', actor: 'Gus', title: '' }, translate(dictionary))
  expect(title).toContain(dictionary.untitledSession)
})
