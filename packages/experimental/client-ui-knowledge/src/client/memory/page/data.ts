/** Route, scope, date and version-chain helpers for the tabbed Memory page. */

import type { MemoryExplorerFact, MemoryExplorerGovernanceItem } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'

/** Tabs of the tabbed Memory page. */
export type MemoryTab = 'remembered' | 'review' | 'history'

/** Top-level tab of the unified Memory page (`Summary`, `All`, or `Map`). */
export type UnifiedMemoryTab = 'summary' | 'all' | 'map'

/** Location inside the tabbed Memory page. */
export interface MemoryRoute {
  readonly tab: MemoryTab
  readonly unifiedTab: UnifiedMemoryTab
  readonly section?: 'all' | 'review' | 'history' | 'procedures' | 'entities' | 'sources' | undefined
  readonly graph: boolean
  readonly factId?: string | undefined
  /** The fact route names a forget receipt. */
  readonly forgotten: boolean
  /** The route asks for the health details. */
  readonly health: boolean
}

/** A hand-typed or truncated fragment may hold a `%` that encodes nothing. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch (_malformed: unknown) {
    return segment
  }
}

/**
 * Read the tabbed page location from a hash such as `#/memory/history`.
 * @param hash - `window.location.hash`.
 * @returns the location, or null for the workspace route and other pages.
 */
export function parseMemoryRoute(hash: string): MemoryRoute | null {
  const [root, first, second, third] = hash.replace(/^#\/?/, '').replace(/\?.*$/, '').split('/')
  if (root !== 'memory' || first === undefined || first === '') return null
  const base: MemoryRoute = {
    tab: 'remembered',
    unifiedTab: 'summary',
    graph: false,
    forgotten: false,
    health: false,
  }
  if (first === 'summary') return base
  if (first === 'all') {
    const sec = second === 'procedures' || second === 'entities' || second === 'sources' || second === 'history' || second === 'review'
      ? second
      : 'all'
    return { ...base, unifiedTab: 'all', section: sec }
  }
  if (first === 'map') return { ...base, unifiedTab: 'map', graph: true }
  if (first === 'review') {
    return { ...base, tab: 'review', unifiedTab: 'summary', section: 'review', ...(second === undefined ? {} : { factId: decodeSegment(second) }) }
  }
  if (first === 'history') {
    return { ...base, tab: 'history', unifiedTab: 'all', section: 'history', ...(second === undefined ? {} : { factId: decodeSegment(second) }) }
  }
  if (first === 'remembered') {
    const isGraph = second === 'graph'
    return { ...base, unifiedTab: isGraph ? 'map' : 'summary', graph: isGraph }
  }
  if (first === 'health') return { ...base, health: second === 'degraded' }
  if (first === 'fact' && second !== undefined) {
    return { ...base, factId: decodeSegment(second), forgotten: third === 'forgotten' }
  }
  return null
}

/**
 * Identify the scope a fact or item belongs to.
 * @param layer - scope layer.
 * @param id - scope id within the layer.
 * @returns a stable key for the scope picker.
 */
export function scopeKey(layer: string | undefined, id: string | undefined): string {
  return `${layer ?? ''}:${id ?? ''}`
}

const LAYER_KEYS = {
  global: 'memory.layer.global',
  space: 'memory.layer.space',
  project: 'memory.layer.project',
  agent: 'memory.layer.agent',
  session: 'memory.layer.session',
} as const

/**
 * Read the scope a picker key names.
 * @param key - a key from {@link scopeKey}.
 * @returns the layer and scope id, or undefined for a key that names no single scope.
 */
export function scopeOfKey(key: string): { readonly layer: keyof typeof LAYER_KEYS; readonly scopeId: string } | undefined {
  const separator = key.indexOf(':')
  const layer = key.slice(0, Math.max(0, separator))
  return isLayer(layer) ? { layer, scopeId: key.slice(separator + 1) } : undefined
}

function isLayer(value: string): value is keyof typeof LAYER_KEYS {
  return Object.hasOwn(LAYER_KEYS, value)
}

/**
 * Name a scope layer in the reader's language.
 * @param t - knowledge translator.
 * @param layer - scope layer.
 * @returns the layer name, or an empty string when the record has no layer.
 */
export function layerLabel(t: KnowledgeTranslate, layer: MemoryExplorerFact['scopeLayer'] | undefined): string {
  return layer === undefined ? '' : t(LAYER_KEYS[layer])
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>()

function getDateFormatter(locale: string, slot: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}:${slot}`
  let fmt = dateFormatters.get(key)
  if (fmt === undefined) {
    fmt = new Intl.DateTimeFormat(locale, options)
    dateFormatters.set(key, fmt)
  }
  return fmt
}

/**
 * Format a day such as "10月15日" or "Oct 15".
 * @param t - knowledge translator, which names the reader's locale and day pattern.
 * @param iso - an absolute timestamp.
 * @param pattern - day pattern; a quick-date button spaces the numbers apart in its name.
 * @returns the month and day, or the input when it is not a date.
 */
export function shortDate(
  t: KnowledgeTranslate,
  iso: string,
  pattern: 'memory.page.monthDay' | 'memory.page.quickDay' = 'memory.page.monthDay',
): string {
  const date = new Date(iso)
  return Number.isFinite(date.getTime())
    ? t(pattern, {
      month: date.getMonth() + 1,
      monthName: getDateFormatter(t('memory.page.locale'), 'month-short', { month: 'short' }).format(date),
      day: date.getDate(),
    })
    : iso
}

/**
 * Format a day and minute such as "11月28日 16:04".
 * @param t - knowledge translator.
 * @param iso - an absolute timestamp.
 * @returns the day and local time, or the input when it is not a date.
 */
export function shortDateTime(t: KnowledgeTranslate, iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  const clock = [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, '0')).join(':')
  return t('memory.page.dayTime', { day: shortDate(t, iso), time: clock })
}

/**
 * Format any stored memory timestamp in one consistent calendar style ("Dec 1", or "Dec 1, 2025" in another year).
 * @param t - knowledge translator.
 * @param iso - an absolute timestamp.
 * @param nowMs - reference instant for deciding whether to include the year.
 * @returns formatted short date, or the input when it is not a valid date.
 */
export function formatMemoryDate(t: KnowledgeTranslate, iso: string, nowMs = Date.now()): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  if (date.getFullYear() === new Date(nowMs).getFullYear()) return shortDate(t, iso)
  return getDateFormatter(t('memory.page.locale'), 'ymd-short', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date)
}

/**
 * Format a calendar month group heading ("October", or "October 2025" in another year).
 * @param t - knowledge translator.
 * @param date - date inside the month.
 * @param currentYear - reference calendar year.
 * @returns localized month heading.
 */
export function formatMonthHeading(t: KnowledgeTranslate, date: Date, currentYear: number): string {
  const sameYear = date.getFullYear() === currentYear
  return getDateFormatter(
    t('memory.page.locale'),
    sameYear ? 'month-long' : 'ym-long',
    sameYear ? { month: 'long' } : { year: 'numeric', month: 'long' },
  ).format(date)
}

/**
 * Reconstruct a local midnight `Date` from a `localDayOf` day number without UTC timezone drift.
 * @param dayNumber - days since 1970-01-01 returned by `localDayOf`.
 * @returns local `Date` at 00:00 of that calendar day.
 */
export function localDateFromDay(dayNumber: number): Date {
  const utc = new Date(dayNumber * 86_400_000)
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate())
}

/**
 * Local calendar day of an instant, as a date input value.
 * @param date - any instant.
 * @returns `YYYY-MM-DD` in local time.
 */
export function dayValue(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 10)
}

/**
 * Last instant of a local calendar day.
 * @param day - `YYYY-MM-DD`.
 * @returns the absolute timestamp that closes the day.
 */
export function endOfDay(day: string): string {
  return new Date(`${day}T23:59:59.999`).toISOString()
}

/** The versions of one fact, newest first. */
export type VersionChain = readonly [MemoryExplorerFact, ...MemoryExplorerFact[]]

/**
 * Group facts into version chains by the records that name what they replaced.
 * @param facts - facts including replaced versions.
 * @returns a lookup giving a fact's chain ordered newest first; a fact outside the list is its own chain.
 */
export function versionChains(
  facts: readonly MemoryExplorerFact[],
): (fact: MemoryExplorerFact) => VersionChain {
  const byId = new Map(facts.map(fact => [fact.id, fact]))
  const rootOf = (fact: MemoryExplorerFact): string => {
    const seen = new Set<string>()
    let current = fact
    while (current.supersedesFactId !== undefined && !seen.has(current.id)) {
      seen.add(current.id)
      const previous = byId.get(current.supersedesFactId)
      if (previous === undefined) return current.supersedesFactId
      current = previous
    }
    return current.id
  }
  const groups = new Map<string, [MemoryExplorerFact, ...MemoryExplorerFact[]]>()
  for (const fact of facts) {
    const root = rootOf(fact)
    const group = groups.get(root)
    if (group === undefined) groups.set(root, [fact])
    else group.push(fact)
  }
  const chains = new Map<string, VersionChain>()
  for (const group of groups.values()) {
    group.sort((a, b) => b.validFrom.localeCompare(a.validFrom) || (b.revision ?? 1) - (a.revision ?? 1))
    for (const fact of group) chains.set(fact.id, group)
  }
  return fact => chains.get(fact.id) ?? [fact]
}

/**
 * Whether a fact version is still in force.
 * @param fact - one version.
 * @returns false for replaced, invalidated or archived versions.
 */
export function isCurrent(fact: MemoryExplorerFact): boolean {
  return fact.invalidAt === undefined && fact.archivedAt === undefined
    && fact.epistemicStatus !== 'superseded' && fact.epistemicStatus !== 'invalidated'
}

/**
 * Name one scope: the Space and its agents by name, everything else by layer.
 * @param t - knowledge translator.
 * @param names - display names keyed by `<layer>:<id>`.
 * @param layer - scope layer.
 * @param id - scope id within the layer.
 * @returns the label shown beside a memory.
 */
export function scopeLabel(
  t: KnowledgeTranslate,
  names: Readonly<Record<string, string>> | undefined,
  layer: MemoryExplorerFact['scopeLayer'] | undefined,
  id: string | undefined,
): string {
  if (layer === 'global') return t('memory.page.everyone')
  const name = names?.[scopeKey(layer, id)]
  // The Host names every project the person may read, so an unnamed one is closed to them.
  if (name === undefined) return layer === 'project' && names !== undefined ? t('memory.page.unreadableProject') : layerLabel(t, layer)
  return layer === 'space' ? t('memory.page.namedSpace', { name }) : name
}

const SCOPE_KINDS = { global: 'user:', space: 'team:', project: 'project:', agent: 'agent_private:', session: 'session:' } as const

/**
 * The short kind shown beside a scope name in the scope menu.
 * @param layer - scope layer.
 * @returns the namespace prefix of that layer.
 */
export function scopeKind(layer: MemoryExplorerFact['scopeLayer']): string {
  return SCOPE_KINDS[layer]
}

/**
 * Claims that disagree with a remembered fact and still wait for a decision. They are not memories yet.
 * @param items - the review queue.
 * @returns the fact ids of the unaccepted claims.
 */
export function pendingClaimIds(items: readonly MemoryExplorerGovernanceItem[] | undefined): ReadonlySet<string> {
  return new Set((items ?? []).flatMap(item => item.status === 'pending' && item.id.startsWith('conflict:')
    && item.candidateStatement !== undefined ? [item.id.slice('conflict:'.length)] : []))
}

/**
 * Remembered facts that a pending claim disagrees with.
 * @param items - the review queue.
 * @returns their fact ids.
 */
export function contestedFactIds(items: readonly MemoryExplorerGovernanceItem[] | undefined): ReadonlySet<string> {
  const claims = pendingClaimIds(items)
  return new Set((items ?? []).flatMap(item => item.status === 'pending' ? item.factIds ?? [] : [])
    .filter(id => !claims.has(id)))
}

/**
 * Version number of a fact within its chain. The engine also counts a revision when it closes a replaced
 * record, so only a current version's revision (which counts in-place corrections) can exceed its position.
 * @param chain - versions ordered newest first.
 * @param fact - one member of the chain.
 * @returns the 1-based version number.
 */
export function versionNumber(chain: readonly MemoryExplorerFact[], fact: MemoryExplorerFact): number {
  const index = chain.findIndex(item => item.id === fact.id)
  const position = index < 0 ? 1 : chain.length - index
  return isCurrent(fact) ? Math.max(position, fact.revision ?? 1) : position
}

/**
 * When a fact was first recorded. A later revision, such as the one that gives a replaced fact its end, carries its own time.
 * @param fact - fact or version to date.
 * @returns the ISO instant, or undefined when only a later revision's time is known.
 */
export function firstRecorded(fact: MemoryExplorerFact): string | undefined {
  return fact.firstRecordedFrom ?? ((fact.revision ?? 1) === 1 ? fact.recordedFrom : undefined)
}
