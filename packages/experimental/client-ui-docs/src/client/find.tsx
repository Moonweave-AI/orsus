/**
 * Find in page for the desktop app, which has no search of its own: a small bar over the open page. Matches are drawn
 * with the CSS Custom Highlight API, and folded blocks holding the query open while the bar is up.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/find
 */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { isComposingKey, kit, QuietField } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

const { IconButton } = kit

/** The lower-case text the find bar looks for; empty while it is closed. */
export const FindQuery = createContext('')

/**
 * Whether folded content has to open because it holds what is being looked for.
 * @param text - stored text of the folded content.
 * @returns true when the query occurs in it.
 */
export function useFoundIn(text: string): boolean {
  const query = useContext(FindQuery)
  return query !== '' && text.toLowerCase().includes(query)
}

/** One occurrence: a range of shown text, or a field that holds the words. */
export type FindMatch = Range | HTMLElement

/** Elements whose text runs belong together; formatting inside them does not split a match. */
const BLOCK = 'div, p, li, td, th, h1, h2, h3, h4, h5, h6, summary, pre, button'

/** Lower case without changing the length, so offsets still point into the shown text. */
const fold = (text: string): string => Array.from(text, (char) => {
  const low = char.toLowerCase()
  return low.length === char.length ? low : char
}).join('')

/**
 * Every occurrence of a query under `root`, in reading order.
 * @param root - the page element to search.
 * @param query - text to look for; case is ignored.
 * @returns ranges over shown text, and fields whose value holds the query.
 */
export function findMatches(root: HTMLElement, query: string): readonly FindMatch[] {
  const needle = fold(query)
  if (needle === '') return []
  const out: FindMatch[] = []
  let run: Text[] = []
  let owner: Element | null = null
  const flush = (): void => {
    const text = fold(run.map(node => node.data).join(''))
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange()
      let start = 0
      for (const node of run) {
        const end = start + node.length
        if (at >= start && at < end) range.setStart(node, at - start)
        if (at + needle.length > start && at + needle.length <= end) range.setEnd(node, at + needle.length - start)
        start = end
      }
      out.push(range)
    }
    run = []
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.matches('input:not([type="file"]), textarea') && fold((node as HTMLInputElement).value).includes(needle)) {
        flush()
        out.push(node as HTMLElement)
      }
      continue
    }
    const parent = (node as Text).parentElement
    if (parent === null || parent.closest('[data-find-bar], select, style') !== null) continue
    const block = parent.closest(BLOCK)
    if (block !== owner) { flush(); owner = block }
    run.push(node as Text)
  }
  flush()
  return out
}

const elementOf = (match: FindMatch): Element | null => match instanceof Range ? match.startContainer.parentElement : match

/** Draw all matches, and the current one apart, where the platform can highlight ranges. */
function paint(matches: readonly FindMatch[], current: number): () => void {
  const registry = (globalThis.CSS as (typeof CSS & { highlights?: Map<string, unknown> }) | undefined)?.highlights
  const Highlighter = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (registry === undefined || Highlighter === undefined) return () => {}
  const ranges = matches.filter(match => match instanceof Range)
  registry.set('dx-find', new Highlighter(...ranges))
  const at = matches[current]
  registry.set('dx-find-current', new Highlighter(...at instanceof Range ? [at] : []))
  return () => { registry.delete('dx-find'); registry.delete('dx-find-current') }
}

/**
 * Listen for Cmd or Ctrl+F while `enabled`, and show the bar that searches `root`.
 * @param props - the page element, whether this page takes the shortcut, the query it shares, and copy.
 * @returns the bar, or nothing while it is closed.
 */
export function FindBar({ root, enabled, onQuery, t }: {
  readonly root: RefObject<HTMLElement | null>
  readonly enabled: boolean
  /** Receives the lower-case query, empty once the bar closes. */
  readonly onQuery: (query: string) => void
  readonly t: DocsT
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<readonly FindMatch[]>([])
  const [at, setAt] = useState(0)
  const bar = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      setOpen(true)
      const field = bar.current?.querySelector('input')
      field?.focus()
      field?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [enabled])

  const needle = open ? query.toLowerCase() : ''
  useEffect(() => { onQuery(needle); setAt(0) }, [needle])
  useEffect(() => () => { onQuery('') }, [])

  // The page changes under the bar: typing, folded blocks opening, another writer.
  useEffect(() => {
    const page = root.current
    if (page === null || needle === '') { setMatches([]); return }
    const search = (): void => { setMatches(findMatches(page, needle)) }
    search()
    const observer = new MutationObserver(search)
    observer.observe(page, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect() }
  }, [needle, root])

  const current = matches.length === 0 ? 0 : ((at % matches.length) + matches.length) % matches.length
  useEffect(() => paint(matches, current), [matches, current])
  useEffect(() => {
    const match = matches[current]
    if (match !== undefined) elementOf(match)?.scrollIntoView({ block: 'center' })
  }, [current, needle, matches.length])

  if (!open) return null
  const close = (): void => { setOpen(false) }
  return (
    <div ref={bar} className={css.findBar} data-find-bar="" role="search" onKeyDown={(event) => {
      if (isComposingKey(event)) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
      else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault()
        setAt(current + (event.shiftKey ? -1 : 1))
      }
    }}>
      <QuietField autoFocus size="sm" value={query} onChange={setQuery} label={t('find.label')} placeholder={t('find.label')} width={180} />
      <span className={css.caption} aria-live="polite">{needle === '' ? '' : matches.length === 0 ? t('find.none') : `${current + 1}/${matches.length}`}</span>
      <IconButton size="xs" icon={ChevronUp} label={t('find.previous')} disabled={matches.length === 0} onClick={() => { setAt(current - 1) }} />
      <IconButton size="xs" icon={ChevronDown} label={t('find.next')} disabled={matches.length === 0} onClick={() => { setAt(current + 1) }} />
      <IconButton size="xs" icon={X} label={t('close')} onClick={close} />
    </div>
  )
}
