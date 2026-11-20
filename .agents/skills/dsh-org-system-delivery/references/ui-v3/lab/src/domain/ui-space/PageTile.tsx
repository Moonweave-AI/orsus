/** PageTile: gallery card for one Space page (icon tile, title, snippet, edited time, audience tag). Lands in ui-space. */
import { Card, cx } from '../../ds/index.ts'
import { avatarHues, hueOf } from '../../ds/Avatar.tsx'
import { loc as locText, relativeTime, useLang, useT } from '../../i18n/index.ts'
import type { Page } from '../../store/index.ts'
import css from './pageTile.module.css'

/** Categorical hue for a page icon tile, stable per page id. */
export const pageHue = (id: string): string => avatarHues[hueOf(id)] as string

/**
 * One page as a raised card.
 * @param props.page - the page.
 * @param props.snippet - first text line, already localized.
 * @param props.onOpen - called on click or Enter.
 * @param props.compact - single-line variant for dense grids.
 */
export function PageTile({ page, snippet, onOpen, compact = false }: { page: Page; snippet: string; onOpen: () => void; compact?: boolean }) {
  const t = useT()
  const lang = useLang()
  const title = locText(page.title, lang) || t('space.page.untitled')
  return (
    <Card interactive padded={false} className={cx(css.tile, compact && css.compact)} role="button" tabIndex={0} aria-label={title} onClick={onOpen}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen() } }}>
      <span className={css.icon} style={{ '--hue': `var(--dsx-cat-${pageHue(page.id)})` } as React.CSSProperties} aria-hidden="true">{page.icon}</span>
      <span className={css.body}>
        <span className={css.title}>{title}</span>
        {!compact && snippet !== '' && <span className={css.snippet}>{snippet}</span>}
        <span className={css.meta}>{relativeTime(page.updatedAt, lang)}{page.audience !== 'space' && <span className={css.aud}>{t(`space.aud.${page.audience}`)}</span>}</span>
      </span>
    </Card>
  )
}
