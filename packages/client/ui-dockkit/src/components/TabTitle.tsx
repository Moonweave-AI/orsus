/** A tab's title in a strip chip and in a floating panel's header. */
import type { ReactNode } from 'react'
import type { TabRecord } from '../contract/types.ts'
import type { TabRenderer } from '../contract/adapter.ts'
import css from './dockkit.module.css'

/**
 * One line: an embedder's leading glyph and its text, which ends in an ellipsis where it stands in its own `span`.
 * @param props - the tab and the embedder's title renderer, without which the record's own title shows.
 * @returns the title content.
 */
export function TabTitle({ tab, render }: { readonly tab: TabRecord; readonly render: TabRenderer | undefined }): ReactNode {
  return <span className={css.tabTitle} data-dockkit-tab-title>{render?.(tab) ?? <span>{tab.title}</span>}</span>
}
