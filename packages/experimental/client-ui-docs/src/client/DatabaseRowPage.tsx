/**
 * Chrome of one opened database row: the shared peek header with previous, next, side or center toggle, a menu
 * holding the link copy and row commands, and close, over the scrolling row body. Side peek, center peek and full page share it.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseRowPage
 */

import type { ReactNode } from 'react'
import { Maximize2, PanelRight } from 'lucide-react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

const { IconButton, PeekFrame } = kit

/** Where an opened row is shown. */
export type OpenMode = 'side' | 'center' | 'page'

/** Props of {@link DatabaseRowPage}. */
export interface DatabaseRowPageProps {
  readonly t: DocsT
  readonly variant: OpenMode
  readonly onClose: () => void
  /** Open the row `direction` places away in the rows the view shows. */
  readonly onStep: (direction: 1 | -1) => void
  /** Switch between the side and center peek; a full page goes to the side peek. */
  readonly onToggleMode: () => void
  readonly onCopyLink: () => void
  readonly menu: kit.MenuEntry[]
  readonly children: ReactNode
}

/**
 * Render the row header and body.
 * @param props - placement, navigation commands, row menu and body.
 * @returns the row page.
 */
export function DatabaseRowPage({
  t, variant, onClose, onStep, onToggleMode, onCopyLink, menu, children,
}: DatabaseRowPageProps): ReactNode {
  return (
    <div className={css.rowPage} data-variant={variant}>
      <PeekFrame
        title={t('db.peek.title')}
        onPrev={() => { onStep(-1) }}
        onNext={() => { onStep(1) }}
        onCopy={onCopyLink}
        items={menu}
        onClose={onClose}
        actions={(
          <IconButton
            icon={variant === 'side' ? Maximize2 : PanelRight}
            size="xs"
            label={t(variant === 'side' ? 'db.peek.toCenter' : 'db.peek.toSide')}
            onClick={onToggleMode}
          />
        )}
      >
        <div className={css.rowBody}>{children}</div>
      </PeekFrame>
    </div>
  )
}
