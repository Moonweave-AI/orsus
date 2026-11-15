/** Decide whether a form submission may ingest `form.submitted`. */

/** The fields of a rule this decision reads. */
export interface RuleProbe {
  readonly id: string
  readonly enabled: boolean
  readonly native: boolean
  readonly kind: string
  /** Present when the trigger names one form. Absent matches every form in scope. */
  readonly formPageId?: string
  readonly scopePage: string
}

/** `ingest` is safe. `withhold` means some other rule would also run. `none` means nothing matches. */
export type AutomationPlan = 'none' | 'ingest' | 'withhold'

/**
 * Whether a page is inside a rule's scope.
 * An unknown parent or a chain longer than `maxDepth` counts as inside, so a deeper engine cannot
 * run a rule this check missed.
 * @param scopePage - page that owns the rule.
 * @param start - page the event is about.
 * @param parentOf - parent page, null at a known root, or undefined when the parent is not visible.
 * @param maxDepth - how many steps above `start` are inspected.
 * @returns true when the rule should be treated as in scope.
 */
export function scopeIncludes(
  scopePage: string,
  start: string,
  parentOf: (id: string) => string | null | undefined,
  maxDepth: number,
): boolean {
  const seen = new Set<string>()
  let cursor: string | null = start
  for (let depth = 0; cursor !== null && depth <= maxDepth; depth += 1) {
    if (seen.has(cursor)) return false
    if (cursor === scopePage) return true
    seen.add(cursor)
    const parent = parentOf(cursor)
    if (parent === undefined) return true
    cursor = parent
  }
  return cursor !== null
}

/**
 * Choose the automation action for one saved form.
 * Ingest only when every enabled native `form.submitted` rule that would match is listed.
 * @param onSubmit - rule ids the form listed.
 * @param rules - rules visible to the controller.
 * @param pageId - response page.
 * @param viewId - form view id.
 * @param parentOf - parent lookup used by {@link scopeIncludes}.
 * @param maxDepth - scope walk limit.
 * @returns whether to ingest, withhold, or do nothing.
 */
export function automationPlan(
  onSubmit: readonly string[],
  rules: readonly RuleProbe[],
  pageId: string,
  viewId: string,
  parentOf: (id: string) => string | null | undefined,
  maxDepth: number,
): AutomationPlan {
  const firing = rules.filter(rule => matches(rule, viewId, pageId, parentOf, maxDepth))
  if (firing.length === 0) return 'none'
  return firing.every(rule => onSubmit.includes(rule.id)) ? 'ingest' : 'withhold'
}

function matches(
  rule: RuleProbe, viewId: string, pageId: string, parentOf: (id: string) => string | null | undefined, maxDepth: number,
): boolean {
  if (!rule.enabled || !rule.native || rule.kind !== 'form.submitted') return false
  if (rule.formPageId !== undefined && rule.formPageId !== viewId) return false
  return scopeIncludes(rule.scopePage, pageId, parentOf, maxDepth)
}
