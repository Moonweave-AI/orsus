/** Favorites and Recent sections of the sidebar navigation: pinned and recently opened global panels. */
import { useState, type ReactNode } from 'react'
import {
  IconChevronRightOutlineRegular, IconCloseOutlineRegular, IconPlusOutlineRegular, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SidebarPlacesInjected } from './contract/slots.ts'
import type { Place } from './places.ts'
import css from './PlacesSection.module.css'

/** Full props of the Favorites section. */
export type PlacesSectionProps =
  PropsRuntime<'sidebar.navigation'> & InjectFace<SidebarPlacesInjected> & PropsLocale<'sidebar'>

/** Full props of the Recent section, which sits after the session browser. */
export type RecentSectionProps =
  PropsRuntime<'sidebar.recent'> & InjectFace<SidebarPlacesInjected> & PropsLocale<'sidebar'>

function Section({ label, action, children, collapsedLabel }: {
  label: string
  action: ReactNode
  children: ReactNode
  collapsedLabel: string
}) {
  const [open, setOpen] = useState(true)
  return (
    <section className={css.section} aria-label={label}>
      <div className={css.head}>
        <button
          type="button"
          className={css.toggle}
          aria-expanded={open}
          aria-label={collapsedLabel}
          onClick={() => { setOpen(value => !value) }}
        >
          <IconChevronRightOutlineRegular size={12} className={css.chevron} data-open={open || undefined} />
          {label}
        </button>
        {action}
      </div>
      {open && <div className={css.rows}>{children}</div>}
    </section>
  )
}

function Row({ place, open, remove }: {
  place: Place
  open: (panel: MainPanelId) => void
  remove?: { label: string; run: () => void }
}) {
  return (
    <div className={css.row}>
      <button type="button" className={css.go} onClick={() => { open(place.panel) }}>
        <span className={css.label}>{place.label}</span>
      </button>
      {remove !== undefined && (
        <Tooltip label={remove.label} delayMs={500} portal>
          <button type="button" className={css.remove} aria-label={remove.label} onClick={remove.run}>
            <IconCloseOutlineRegular size={12} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}

/**
 * Favorites: pinned panels with a header action that pins the current panel.
 * @param props - sidebar geometry, the place lists and locale.
 * @returns the section, or null in the rail.
 */
export function FavoritesSection({
  wide, usePlaces, usePanels, usePanelInfo, openPlace, togglePin, unpin, activePlace, t,
}: PlacesSectionProps) {
  const stored = usePlaces(value => value.favorites)
  const registered = usePanels(panels => new Set(panels.map(panel => panel.id)))
  const active = usePanelInfo(info => info.activePanelId)
  const favorites = stored.filter(place => registered.has(place.panel))
  const current = activePlace(active)
  if (!wide || (favorites.length === 0 && current === undefined)) return null
  const pinned = current !== undefined && favorites.some(place => place.panel === current.panel)
  return (
    <Section
      label={t('favorites.label')}
      collapsedLabel={t('favorites.toggle')}
      action={current === undefined || pinned
        ? null
        : (
          <Tooltip label={t('favorites.pin')} delayMs={500} portal>
            <button type="button" className={css.action} aria-label={t('favorites.pin')} onClick={() => { togglePin(current) }}>
              <IconPlusOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
    >
      {favorites.map(place => (
        <Row
          key={place.panel}
          place={place}
          open={openPlace}
          remove={{ label: t('favorites.unpin'), run: () => { unpin(place.panel) } }}
        />
      ))}
    </Section>
  )
}

/**
 * Recent: the last opened panels, newest first, with a header action that clears them.
 * @param props - sidebar geometry, the place lists and locale.
 * @returns the section, or null in the rail or when nothing was opened yet.
 */
export function RecentSection({ wide, usePlaces, usePanels, openPlace, clearRecent, t }: RecentSectionProps) {
  const stored = usePlaces(value => value.recent)
  const registered = usePanels(panels => new Set(panels.map(panel => panel.id)))
  const recent = stored.filter(place => registered.has(place.panel))
  if (!wide || recent.length === 0) return null
  return (
    <Section
      label={t('recent.label')}
      collapsedLabel={t('recent.toggle')}
      action={(
        <Tooltip label={t('recent.clear')} delayMs={500} portal>
          <button type="button" className={css.action} aria-label={t('recent.clear')} onClick={clearRecent}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </Tooltip>
      )}
    >
      {recent.map(place => <Row key={place.panel} place={place} open={openPlace} />)}
    </Section>
  )
}
