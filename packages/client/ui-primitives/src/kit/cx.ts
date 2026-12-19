/**
 * Join the truthy class names; the lab markup combines several module classes per element.
 * @param names - class names or falsy placeholders to omit.
 * @returns space-separated class list.
 */
export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}
