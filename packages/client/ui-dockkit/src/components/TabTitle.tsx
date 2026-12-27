/** A tab's title in a strip chip and in a floating panel's header. */
import { useRef, type ReactNode } from 'react'
import { useContentMarks, type ContentMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { TabRecord } from '../contract/types.ts'
import type { TabRenderer } from '../contract/adapter.ts'
import css from './dockkit.module.css'

/** A span that holds the leading glyph stays visible when a narrow strip shows icons only. */
const TITLE_MARKS: readonly ContentMark[] = [{ target: 'span', has: 'svg', attribute: 'data-dockkit-title-glyph' }]

/**
 * One line: an embedder's leading glyph and its text, which ends in an ellipsis where it stands in its own `span`.
 * @param props - the tab and the embedder's title renderer, without which the record's own title shows.
 * @returns the title content.
 */
export function TabTitle({ tab, render }: { readonly tab: TabRecord; readonly render: TabRenderer | undefined }): ReactNode {
  const title = useRef<HTMLSpanElement>(null)
  useContentMarks(title, TITLE_MARKS)
  return <span ref={title} className={css.tabTitle} data-dockkit-tab-title>{render?.(tab) ?? <span>{tab.title}</span>}</span>
}
