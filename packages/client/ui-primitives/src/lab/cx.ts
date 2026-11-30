/** Join the truthy class names; the lab markup combines several module classes per element. */
export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ')
}
