/** Series colours: the categorical palette as CSS variables defined in `charts.module.css` (`--ch-<name>`). */

/** Categorical colour names in series order. */
export const CATEGORICAL = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose', 'fuchsia', 'slate'] as const
/** One categorical colour name. */
export type CatColor = (typeof CATEGORICAL)[number]

/**
 * Resolve a series colour.
 * @param index - series position, used when no explicit colour is given.
 * @param explicit - a categorical name or any CSS colour.
 * @returns a CSS colour value.
 */
export function seriesColor(index: number, explicit?: string | undefined): string {
  if (explicit === undefined) return `var(--ch-${CATEGORICAL[index % CATEGORICAL.length] as string})`
  return (CATEGORICAL as readonly string[]).includes(explicit) ? `var(--ch-${explicit})` : explicit
}
