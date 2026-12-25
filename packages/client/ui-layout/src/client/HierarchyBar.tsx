/** Strictly hierarchical breadcrumbs for the selected panel. */
import { useState, type ReactNode } from 'react'
import { IconChevronRightOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { Crumb } from './breadcrumbs.ts'
import css from './AppFrame.module.css'

/** The selected panel's path and the layout copy. */
export interface HierarchyBarProps {
  readonly useBreadcrumbs: SnapshotSelectorHook<readonly Crumb[]>
  readonly trailText: PropsLocale<'shortcuts.layout'>['t']
  /** Quiet icon actions at the bar's right end. */
  readonly barActions?: ReactNode
  /** The Space that owns the page; rendered as the first crumb when its occupant renders content. */
  readonly spaceRoot?: ReactNode
}

/**
 * Show the path from its group to the current entity. Ancestors with a command
 * are buttons; groups and the current entity are plain text.
 * @param props - the registered path and localized chrome.
 * @returns the navigation landmark.
 */
export function HierarchyBar({ useBreadcrumbs, trailText, barActions, spaceRoot }: HierarchyBarProps) {
  const crumbs = useBreadcrumbs(path => path)
  const hideSpaceRoot = crumbs[0]?.omitSpaceRoot === true
    || crumbs[0]?.id === 'space:all'
    || crumbs[0]?.id === 'space:create'
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<readonly Crumb[]>()
  const open = async (select: NonNullable<Crumb['select']>): Promise<void> => {
    setPending(true)
    setFailed(undefined)
    try {
      await select()
    } catch (_error: unknown) {
      // The owner's command failed; the current page stays and the failure shows beside its path.
      setFailed(crumbs)
    } finally {
      setPending(false)
    }
  }
  return (
    <nav className={css.trailBar} data-window-drag aria-label={trailText('breadcrumbs.label')} aria-busy={pending}>
      <ol className={css.trailCrumbs}>
        {spaceRoot != null && spaceRoot !== false && !hideSpaceRoot && (
          <li className={css.trailSegment} data-shell-space-root={crumbs[0]?.omitSpaceRoot === 'phone' ? 'wide' : 'always'}>
            {spaceRoot}
            <IconChevronRightOutlineRegular size={12} className={css.trailArrow} aria-hidden="true" />
          </li>
        )}
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1
          const select = last ? undefined : crumb.select
          return (
            <li key={crumb.id} className={last ? css.trailCurrent : css.trailSegment}
              aria-current={last ? 'page' : undefined}>
              {select === undefined
                ? last ? crumb.label : <span className={css.crumbText}>{crumb.label}</span>
                : <button type="button" className={css.trailLink} disabled={pending}
                  onClick={() => { void open(select) }}>{crumb.label}</button>}
              {!last && <IconChevronRightOutlineRegular size={12} className={css.trailArrow} aria-hidden="true" />}
            </li>
          )
        })}
      </ol>
      {failed === crumbs && <span className={css.trailFailure} role="alert">{trailText('trail.unavailable')}</span>}
      {barActions}
    </nav>
  )
}
