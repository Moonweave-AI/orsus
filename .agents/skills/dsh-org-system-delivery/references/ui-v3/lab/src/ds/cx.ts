/** Tiny class-name joiner (the lab has no clsx alias for new code). Falsy values are skipped. */
export type ClassValue = string | false | null | undefined

/**
 * Join class names, skipping falsy values.
 * @param values - class names or falsy placeholders.
 * @returns the space-joined class string.
 */
export function cx(...values: ClassValue[]): string {
  return values.filter(Boolean).join(' ')
}
