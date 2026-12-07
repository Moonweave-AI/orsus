/**
 * Deployment refusal policy for requests that depict named private persons.
 * @module @moonweaveai/cantilune-experimental-media/policy
 */

const CJK = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u

function normalize(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim()
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Whether a prompt names one of the refused persons.
 * Latin and other spaced scripts match whole words, so "Ann" does not match "Annex". Han, Kana, and Hangul
 * names have no word separators and match as substrings.
 * @param text - prompt or speech text.
 * @param names - refused names from the deployment config.
 * @returns true when any name occurs in the text.
 */
export function namesRefusedPerson(text: string, names: readonly string[]): boolean {
  const haystack = normalize(text)
  return names.some((raw) => {
    const name = normalize(raw)
    if (CJK.test(name)) return haystack.includes(name)
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'u').test(haystack)
  })
}
