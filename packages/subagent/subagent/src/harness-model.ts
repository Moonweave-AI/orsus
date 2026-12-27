/**
 * A CLI that refuses the model the member chose says so in its own words; these recognise it.
 *
 * @module @moonweaveai/orsus-subagent/harness-model
 */

const MODEL_REFUSALS = [
  /not (?:be )?(?:found|exist|available|supported|recogni[sz]ed)|(?:does|may) not exist|not_found/iu,
  /unknown|invalid|unsupported|no access|issue with the selected|does not offer/iu,
]

/**
 * Recognize an error that rejects the chosen model.
 * @param text - an error a CLI or its adapter reported.
 * @returns whether it says the chosen model cannot be used.
 */
export function isModelRefusal(text: string | undefined): boolean {
  if (text === undefined) return false
  return /model/iu.test(text) && MODEL_REFUSALS.some(refusal => refusal.test(text))
}
