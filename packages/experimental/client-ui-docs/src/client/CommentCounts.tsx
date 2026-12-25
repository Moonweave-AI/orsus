/**
 * Comment counts drawn after the last word of each commented block of a page.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/CommentCounts
 */

import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import { useEffect, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { MessageSquare } from 'lucide-react'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

interface PlacedCount { readonly block: string; readonly count: number; readonly left: number; readonly top: number }

/** Height of the button in Docs.module.css, in pixels. */
const HEIGHT = 20

/** Measure where the text of each counted block ends, relative to the positioned `wrap`. */
function place(wrap: HTMLElement, counts: ReadonlyMap<string, number>): readonly PlacedCount[] {
  const origin = wrap.getBoundingClientRect()
  return [...counts].flatMap(([block, count]) => {
    const text = wrap.querySelector(`:scope > [role='textbox'] > [data-be-row][data-id="${block}"] > [data-be-text]`)
    if (text === null) return []
    const range = document.createRange()
    range.selectNodeContents(text)
    const end = [...range.getClientRects()].at(-1)
    return end === undefined ? [] : [{ block, count, left: end.right - origin.left, top: end.top - origin.top + (end.height - HEIGHT) / 2 }]
  })
}

/**
 * Draw one button with the number of open comments after each commented block.
 * @param props - the positioned element around the editor, open comments by block id, text, and the open command.
 * @returns the buttons, laid over the editor so its text stays unchanged.
 */
export function CommentCounts({ wrap, counts, t, onOpen }: {
  readonly wrap: RefObject<HTMLElement | null>
  readonly counts: ReadonlyMap<string, number>
  readonly t: DocsT
  readonly onOpen: () => void
}): ReactNode {
  const [placed, setPlaced] = useState<readonly PlacedCount[]>([])
  const measure = (): void => {
    if (wrap.current === null) return
    const next = place(wrap.current, counts)
    setPlaced(prior => JSON.stringify(prior) === JSON.stringify(next) ? prior : next)
  }
  // Every page render can move the end of a block, so the positions follow each one.
  useLayoutEffect(measure)
  useEffect(() => {
    if (wrap.current === null) return
    const observer = new ResizeObserver(measure)
    observer.observe(wrap.current)
    return () => { observer.disconnect() }
  })
  return placed.map(({ block, count, left, top }) => (
    <Button variant="ghost" size="xs" key={block} className={css.commentCount} style={{ left, top }} aria-label={t('comments.view', { count })} onClick={onOpen}>
      <MessageSquare size={12} />{count}
    </Button>
  ))
}
