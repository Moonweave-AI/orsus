/**
 * What a flow row holds, written on the row and its column so spacing rules select attributes: a `:has()` on the
 * column or on every row would be re-checked for each streamed character.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { watchContent } from '@moonweaveai/orsus-client-ui-primitives'

const EMPTY_NODE = ':scope > [data-slot="conversation.chat.node"]:empty'
const TURN_NAME = '[data-chat-turn-header] > [data-slot] > *'

/** Rows of each column that name an agent. */
const namedRows = new WeakMap<Element, Set<Element>>()

/** Record one row's naming and set `data-chat-named` on the column while any of its rows names an agent. */
function nameRow(column: Element, row: Element, named: boolean): void {
  const rows = namedRows.get(column) ?? new Set<Element>()
  namedRows.set(column, rows)
  if (named) rows.add(row)
  else rows.delete(row)
  column.toggleAttribute('data-chat-named', rows.size > 0)
}

/**
 * Mark a row whose renderer drew nothing (`data-chat-node-empty`). A Turn row is also marked when it names no
 * agent and folds nothing (`data-chat-turn-silent`), and its column when it does name one.
 * @param ref - the row element.
 * @param turnRow - whether the row is the Turn's own header row.
 */
export function useRowMarks(ref: RefObject<HTMLElement | null>, turnRow: boolean): void {
  const named = useRef<{ column: Element; row: Element }>()
  useLayoutEffect(() => {
    const row = ref.current
    if (row === null) return
    const column = row.closest('[data-chat-column]')
    return watchContent(row, () => {
      row.toggleAttribute('data-chat-node-empty', row.querySelector(EMPTY_NODE) !== null)
      if (!turnRow) return
      const names = row.querySelector(TURN_NAME) !== null
      row.toggleAttribute('data-chat-turn-silent', !names && row.querySelector('[data-turn-process]') === null)
      if (column === null) return
      named.current = { column, row }
      nameRow(column, row, names)
    }, { subtree: turnRow })
  })
  useEffect(() => () => {
    if (named.current !== undefined) nameRow(named.current.column, named.current.row, false)
  }, [])
}
