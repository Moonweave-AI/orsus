/** What a button's event becomes: a draft, an address, or a refusal. */
import { expect, it } from 'vitest'
import type { ActionEvent } from '@openuidev/react-lang'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { outcomeOf } from '../src/client/actions.ts'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en)
const event = (type: string, params: Record<string, unknown> = {}, extra: Partial<ActionEvent> = {}): ActionEvent =>
  ({ type, params, humanFriendlyMessage: '', ...extra })

it('asks for an operation with or without input and refuses what cannot be sent', () => {
  expect(outcomeOf(event('Call', { connection: 'a-1', operation: 'list' }), t))
    .toEqual({ kind: 'say', text: 'Use connector_call to run the operation "list" on the connection "a-1".' })
  for (const params of [
    { connection: 1, operation: 'x' },
    { connection: 'a', operation: 'x y' },
    { connection: 'a', operation: 'x', input: { body: 'z'.repeat(2001) } },
  ]) expect(outcomeOf(event('Call', params), t)).toEqual({ kind: 'refused' })
  expect(outcomeOf(event('unknown', {}, { humanFriendlyMessage: 'hi' }), t)).toEqual({ kind: 'refused' })
  expect(outcomeOf(event('continue_conversation'), t)).toEqual({ kind: 'refused' })
})

it('takes field values and a text context into the draft', () => {
  const formState = { f: { done: { value: false }, note: { value: 'n' } } }
  expect(outcomeOf(event('continue_conversation', { context: 'order 4' }, { humanFriendlyMessage: 'Go', formName: 'f', formState }), t))
    .toEqual({ kind: 'say', text: 'Go\nContext: order 4\nValues:\n- done: no\n- note: n' })
  expect(outcomeOf(event('continue_conversation', {}, { humanFriendlyMessage: 'Go', formName: 'gone' }), t))
    .toEqual({ kind: 'say', text: 'Go' })
})
