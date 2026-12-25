/**
 * Page templates a member can use: the ones the Space shares, held by the Host, and the ones kept in this browser's
 * local storage.
 */
import { useSyncExternalStore } from 'react'
import type { DocTemplateEntity, TemplateDb, TemplateMeta } from './types.ts'

/** A page template saved from a page body. */
export interface CustomTemplate {
  readonly id: string
  readonly title: string
  readonly scope: 'space' | 'mine'
  readonly body: string
  /** Preselected in the new page dialog. */
  readonly isDefault: boolean
  /** Number of pages created from it. */
  readonly used: number
  readonly meta?: TemplateMeta
  readonly db?: TemplateDb
  /** Held by the Host for every member; a `space` template without it exists only in this browser. */
  readonly shared?: true
}

/**
 * Put the Space's templates before the ones of this browser.
 * @param shared - templates the Host serves.
 * @param local - templates of this browser.
 * @returns one list for menus and dialogs.
 */
export function allTemplates(shared: readonly DocTemplateEntity[], local: readonly CustomTemplate[]): readonly CustomTemplate[] {
  return [
    ...shared.map((row): CustomTemplate => ({
      id: row.id,
      title: row.title,
      scope: 'space',
      body: row.body,
      isDefault: row.isDefault,
      used: row.used,
      shared: true,
      ...row.meta === undefined ? {} : { meta: row.meta },
      ...row.db === undefined ? {} : { db: row.db },
    })),
    ...local,
  ]
}

const KEY = 'docs.templates'
const listeners = new Set<() => void>()
let cache: readonly CustomTemplate[] | null = null

function isTemplate(value: unknown): value is CustomTemplate {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Partial<Record<keyof CustomTemplate, unknown>>
  return typeof item.id === 'string' && typeof item.title === 'string' && typeof item.body === 'string'
    && (item.scope === 'space' || item.scope === 'mine') && typeof item.isDefault === 'boolean' && typeof item.used === 'number'
}

function load(): readonly CustomTemplate[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(isTemplate) : []
  } catch (_unreadableStorage) {
    // Storage is blocked or holds text that is not JSON: there are no saved templates to offer.
    return []
  }
}

/**
 * Read the saved templates.
 * @returns the templates, oldest first.
 */
export function getCustomTemplates(): readonly CustomTemplate[] {
  cache ??= load()
  return cache
}

/**
 * Replace the saved templates and notify subscribers.
 * @param next - the new list.
 */
export function setCustomTemplates(next: readonly CustomTemplate[]): void {
  cache = next
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch (_storageFull) {
    // Quota or privacy mode: the list still applies until the page reloads.
  }
  for (const listener of listeners) listener()
}

/**
 * Subscribe a component to the saved templates.
 * @returns the current list.
 */
export function useCustomTemplates(): readonly CustomTemplate[] {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getCustomTemplates,
  )
}

/**
 * Find why a template name cannot be used.
 * @param name - the typed name.
 * @param taken - names of the other templates.
 * @returns the locale key of the problem, or null.
 */
export function templateNameProblem(name: string, taken: readonly string[]): 'tpl.nameEmpty' | 'tpl.nameTaken' | null {
  const value = name.trim().toLowerCase()
  if (value === '') return 'tpl.nameEmpty'
  return taken.some(other => other.trim().toLowerCase() === value) ? 'tpl.nameTaken' : null
}
