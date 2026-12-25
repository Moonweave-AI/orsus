/** Open the rule editor from anywhere: a stored rule by its address, a draft handed over in this tab's storage. */
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { AutomationItem } from '../controller.ts'
import { emptyForm, formOf, type RuleForm } from './model.ts'
import { automationsHash } from './route.ts'

/** A rule that is not saved yet, in the fields the Host stores. */
export interface RuleDraft {
  readonly title?: string | undefined
  readonly triggerSpec?: Readonly<Record<string, JsonValue>> | undefined
  readonly conditions?: Readonly<Record<string, JsonValue>> | undefined
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[] | undefined
}

const KEY = 'orsus.automations.draft'
let handoffs = 0

/**
 * The editor state of a draft.
 * @param draft - fields; missing ones take the empty rule's values.
 * @returns the form.
 */
export function formOfDraft(draft: RuleDraft): RuleForm {
  const form = formOf({
    kind: 'automation', id: '', title: draft.title ?? '', owner: '', cadence: '', on: false, overlap: 'skip', notify: true, history: [],
    ...(draft.triggerSpec === undefined ? {} : { triggerSpec: draft.triggerSpec }),
    ...(draft.conditions === undefined ? {} : { conditions: draft.conditions }),
    ...(draft.actions === undefined ? {} : { actions: draft.actions }),
  })
  return draft.triggerSpec === undefined ? { ...form, trigger: emptyForm().trigger } : form
}

/**
 * Show a rule or a draft in the editor, switching to the Automations page.
 * @param target - stored rule, or a draft.
 */
export function openEditor(target: AutomationItem | RuleDraft): void {
  if ('id' in target) {
    window.location.hash = automationsHash({ view: 'rule', id: target.id })
    return
  }
  window.sessionStorage.setItem(KEY, JSON.stringify(target))
  // The counter makes the address differ each time, so an open editor takes the new draft.
  handoffs += 1
  window.location.hash = `${automationsHash({ view: 'new' })}?draft=${handoffs}`
}

/**
 * Take the draft {@link openEditor} handed over, once.
 * @returns the draft, or undefined when none waits.
 */
export function takeDraft(): RuleDraft | undefined {
  const text = window.sessionStorage.getItem(KEY)
  if (text === null) return undefined
  window.sessionStorage.removeItem(KEY)
  try {
    return JSON.parse(text) as RuleDraft
  } catch (_error) {
    // Storage that something else wrote over holds no draft; the editor starts empty.
    return undefined
  }
}
