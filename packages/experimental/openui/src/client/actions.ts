/** Turn what a button asks for into a message the person reads and sends, or an address to open. */

import type { ActionEvent } from '@openuidev/react-lang'
import { CALL_ACTION, LIMITS } from '../schema.ts'
import type { Translate } from './locales.ts'
import { record, text, webUrl } from './values.ts'

/** What one pressed button leads to. */
export type Outcome =
  | { readonly kind: 'say'; readonly text: string }
  | { readonly kind: 'open'; readonly url: string }
  | { readonly kind: 'refused' }

/** Names of connections and operations: no spaces or line breaks, so neither can carry an instruction. */
const NAME = /^[\w.:/-]{1,100}$/

function values(event: ActionEvent, t: Translate): string[] {
  if (event.formName === undefined) return []
  const fields = Object.entries(record(record(event.formState)[event.formName]))
  if (fields.length === 0) return []
  return [t('action.values'), ...fields.map(([name, field]) => {
    const { value } = record(field)
    const shown = typeof value === 'boolean'
      ? t(value ? 'action.yes' : 'action.no')
      // A checklist holds the labels that are ticked.
      : Array.isArray(value) ? value.map(entry => text(entry)).join(', ') : text(value, LIMITS.text)
    return `- ${name}: ${shown}`
  })]
}

/**
 * Decide the outcome of one action event.
 * @param event - the renderer's event.
 * @param t - this package's translator.
 * @returns a message to put into the message box, a checked address, or a refusal.
 */
export function outcomeOf(event: ActionEvent, t: Translate): Outcome {
  // The type is one of the language's two built-in actions or the name of a custom one.
  const type: string = event.type
  if (type === 'open_url') {
    const url = webUrl(event.params.url)
    return url === undefined ? { kind: 'refused' } : { kind: 'open', url }
  }
  if (type === CALL_ACTION) {
    const { connection, operation, input } = event.params
    if (typeof connection !== 'string' || typeof operation !== 'string' || !NAME.test(connection) || !NAME.test(operation)) {
      return { kind: 'refused' }
    }
    const json = input === undefined || input === null ? undefined : JSON.stringify(record(input))
    if (json !== undefined && json.length > LIMITS.input) return { kind: 'refused' }
    const lines = [t('action.call', { connection, operation })]
    if (json !== undefined) lines.push(t('action.input', { input: json }))
    return { kind: 'say', text: [...lines, ...values(event, t)].join('\n') }
  }
  const message = text(event.humanFriendlyMessage, LIMITS.text)
  if (type !== 'continue_conversation' || message === '') return { kind: 'refused' }
  const lines = [message]
  const context: unknown = event.params.context
  if (context !== undefined && context !== null) {
    lines.push(t('action.context', { context: text(typeof context === 'string' ? context : JSON.stringify(context), LIMITS.input) }))
  }
  return { kind: 'say', text: [...lines, ...values(event, t)].join('\n') }
}
