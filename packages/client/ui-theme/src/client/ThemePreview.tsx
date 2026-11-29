/** Miniature of the app chrome painted with a theme's generated tokens. */
import type { ThemeTokenMap } from '../theme-spec.ts'
import css from './ThemePreview.module.css'

/** Props of {@link ThemePreview}. */
export interface ThemePreviewProps {
  /** Generated tokens; absent previews the stylesheet palette of the surrounding app. */
  tokens?: ThemeTokenMap | undefined
  /** Larger variant used beside the builder controls. */
  large?: boolean
}

/**
 * Render a sidebar, list rows, an accent control, and text in the given tokens.
 * @param props - tokens and size.
 * @returns the decorative preview, hidden from assistive technology.
 */
export function ThemePreview({ tokens, large = false }: ThemePreviewProps) {
  return (
    <div className={css.preview} data-large={large || undefined} style={tokens} aria-hidden="true">
      <div className={css.sidebar}><i /><i /><i /></div>
      <div className={css.main}>
        <b className={css.title} />
        <span className={css.row}><u /><em /></span>
        <span className={css.row} data-selected="true"><u /><em /></span>
        <span className={css.row}><u /><em /></span>
        <span className={css.accent} />
      </div>
    </div>
  )
}
