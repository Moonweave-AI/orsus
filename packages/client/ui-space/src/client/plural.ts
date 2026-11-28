/** Singular selection for count-bearing Space strings. */

/**
 * Wrap a translator so a call whose `count` value is 1 uses the `<key>.one` entry when the dictionary defines one.
 * @param translate - translator bound to the Space dictionary.
 * @param singular - keys that have a `.one` entry.
 * @returns a translator with the same signature.
 */
export function withSingular<K extends string, V extends Record<string, string | number>>(
  translate: (key: K, values?: V) => string,
  singular: ReadonlySet<string>,
): (key: K, values?: V) => string {
  return (key, values) => {
    const one = `${key}.one`
    return values?.count === 1 && singular.has(one) ? translate(one as K, values) : translate(key, values)
  }
}

/**
 * Collect the keys of a dictionary that end in `.one`.
 * @param dictionary - Space dictionary.
 * @returns the set of singular keys.
 */
export function singularKeys(dictionary: Record<string, string>): ReadonlySet<string> {
  return new Set(Object.keys(dictionary).filter(key => key.endsWith('.one')))
}
