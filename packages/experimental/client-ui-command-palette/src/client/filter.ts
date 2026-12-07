/** Query parsing, section filtering, and ranking for the command palette. */

import { rankByName } from '@moonweaveai/cantilune-client-ui-primitives'
import { PALETTE_SECTIONS } from './types.ts'
import type { PaletteFilter, PaletteItem, PaletteSection } from './types.ts'

/** Query with an optional leading section prefix resolved. */
export interface ParsedQuery {
  /** Section constraint from the prefix, otherwise the active pill. */
  readonly filter: PaletteFilter
  /** Query text without the prefix. */
  readonly text: string
}

const PREFIXES: Readonly<Record<string, PaletteSection>> = {
  '#': 'navigate',
  '+': 'create',
  '>': 'commands',
  '?': 'search',
}

const CREATE_ORDER = [
  'create:task', 'create:capture-task', 'create:project', 'create:automation',
  'create:session', 'create:agent', 'command:sidebar', 'command:theme',
]
const CREATE_UTILITIES = new Set(['command:sidebar', 'command:theme'])

const defaultRank = (item: PaletteItem): number => {
  const index = CREATE_ORDER.indexOf(item.id)
  return index === -1 ? CREATE_ORDER.length : index
}

/**
 * Whether a character selects a palette section.
 * Mode prefixes cannot use these characters.
 * @param prefix - one query character.
 * @returns true when the character is `#`, `+`, `>`, or `?`.
 */
export function isSectionPrefix(prefix: string): boolean {
  return Object.hasOwn(PREFIXES, prefix)
}

/**
 * Resolve a leading `#`, `+`, `>` or `?` into a section constraint.
 * @param query - raw input text.
 * @param active - filter pill in effect without a prefix.
 * @returns effective filter and the remaining text.
 */
export function parseQuery(query: string, active: PaletteFilter): ParsedQuery {
  const trimmed = query.trimStart()
  const prefix = trimmed.charAt(0)
  const section = isSectionPrefix(prefix) ? PREFIXES[prefix] : undefined
  if (section !== undefined) return { filter: section, text: trimmed.slice(1).trim() }
  return { filter: active, text: query.trim() }
}

interface Candidate {
  readonly name: string
  readonly label: string
  readonly item: PaletteItem
}

/**
 * Select and rank items for the active filter and query, grouped in section order.
 * Search results bypass text ranking because their source already matched them.
 * @param items - static and provided items.
 * @param results - items returned by search sources.
 * @param filter - active filter pill.
 * @param query - raw input text.
 * @returns matching items, sections in display order and ranked within each.
 */
export function filterItems(
  items: readonly PaletteItem[],
  results: readonly PaletteItem[],
  filter: PaletteFilter,
  query: string,
): readonly PaletteItem[] {
  const parsed = parseQuery(query, filter)
  const inFilter = (item: PaletteItem): boolean => parsed.filter === 'all' || item.section === parsed.filter
  const local = items.flatMap((item) => {
    if (parsed.filter === 'create' && CREATE_UTILITIES.has(item.id)) return [{ ...item, section: 'create' as const }]
    return inFilter(item) && (item.section !== 'search' || parsed.text !== '') ? [item] : []
  })
  const candidates: Candidate[] = local.flatMap(item => [
    { name: item.title, label: item.description ?? '', item },
    ...(item.keywords ?? []).map(name => ({ name, label: item.title, item })),
  ])
  const ranked = parsed.text === '' ? local.sort((a, b) => defaultRank(a) - defaultRank(b))
    : [...new Set(rankByName(candidates, parsed.text).map(c => c.item))]
  const found = new Map(results.map(item => [item.id, { ...item, section: 'search' as const }]))
  const all = [
    ...ranked.filter(item => item.section !== 'search' || !found.has(item.id)),
    ...[...found.values()].filter(inFilter),
  ]
  return PALETTE_SECTIONS.flatMap(section => all.filter(item => item.section === section))
}
