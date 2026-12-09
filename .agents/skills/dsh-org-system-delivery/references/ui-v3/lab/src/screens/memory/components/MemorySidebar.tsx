/**
 * Left Secondary Navigation Sidebar (`MemorySidebar.tsx`).
 * Follows Linear, Raycast, Apple Sidebars HIG (2-level max) & shadcn collapsible spec:
 * 216px expanded -> 48px compact icon rail. Strictly scoped to "Which slice of memory am I browsing?"
 */
import { Tooltip } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { CommunityData } from '../state/memoryStore.ts'
import { selectionStore, useSelectionStore, type MemoryNavSection } from '../state/selectionStore.ts'
import css from './workspace.module.css'

export interface MemorySidebarProps {
  readonly allCount: number
  readonly pinnedCount: number
  readonly reviewCount: number
  readonly agentSharedCount: number
  readonly communities: readonly CommunityData[]
}

export function MemorySidebar({
  allCount,
  pinnedCount,
  reviewCount,
  agentSharedCount,
  communities,
}: MemorySidebarProps) {
  const t = useT()
  const collapsed = useSelectionStore((s) => s.sidebarCollapsed)
  const section = useSelectionStore((s) => s.section)

  const navBtn = (
    id: MemoryNavSection,
    icon: 'layers' | 'pin' | 'inbox' | 'folder',
    label: string,
    count?: number,
    highlightCount = false,
  ) => {
    const active = section === id
    const el = (
      <button
        key={id}
        type="button"
        className={css.navItem}
        data-active={active || undefined}
        aria-current={active ? 'page' : undefined}
        aria-label={collapsed ? label : undefined}
        onClick={() => { selectionStore.setSection(id) }}
      >
        <span className={css.navIcon}><LucideIcon name={icon} size={16} /></span>
        <span className={css.navLabel}>{label}</span>
        {count !== undefined && count > 0 && (
          <span className={highlightCount ? `${css.navCount} ${css.navCountAlert}` : css.navCount}>
            {count.toLocaleString()}
          </span>
        )}
      </button>
    )
    return collapsed ? <Tooltip key={id} label={label} side="right">{el}</Tooltip> : el
  }

  return (
    <aside
      className={css.sidebar}
      data-collapsed={collapsed || undefined}
      aria-label={t('memory.title')}
    >
      <div className={css.sidebarHead}>
        <div className={css.sidebarBrand}>
          <LucideIcon name="brain-circuit" size={16} />
          <span>{t('memory.title')}</span>
        </div>
        <Tooltip label={collapsed ? t('memory.nav.expand') : t('memory.nav.collapse')} side="right">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={collapsed ? t('memory.nav.expand') : t('memory.nav.collapse')}
            aria-expanded={!collapsed}
            onClick={() => { selectionStore.toggleSidebar() }}
          >
            <LucideIcon name={collapsed ? 'panel-left-open' : 'panel-left-close'} size={16} />
          </button>
        </Tooltip>
      </div>

      <div className={css.sidebarSearchWrap}>
        {collapsed ? (
          <Tooltip label={`${t('memory.nav.search')} (⌘K)`} side="right">
            <button
              type="button"
              className={css.sidebarSearch}
              aria-label={t('memory.nav.search')}
              onClick={() => { selectionStore.setPaletteOpen(true) }}
            >
              <LucideIcon name="search" size={16} />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={css.sidebarSearch}
            onClick={() => { selectionStore.setPaletteOpen(true) }}
          >
            <LucideIcon name="search" size={14} />
            <span className={css.sidebarSearchLabel}>{t('memory.nav.search')}</span>
            <kbd className={css.kbd}>⌘K</kbd>
          </button>
        )}
      </div>

      <nav className={css.sidebarScroll} aria-label={t('memory.nav.workspace')}>
        <div className={css.navGroup}>
          <div className={css.navGroupLabel}>{t('memory.nav.workspace')}</div>
          {navBtn('all', 'layers', t('memory.nav.all'), allCount)}
          {navBtn('pinned', 'pin', t('memory.nav.pinned'), pinnedCount)}
          {navBtn('review', 'inbox', t('memory.nav.review'), reviewCount, reviewCount > 0)}
        </div>

        <div className={css.navGroup}>
          <div className={css.navGroupLabel}>{t('memory.nav.collections')}</div>
          {communities.map((c) => navBtn(`comm:${c.id}`, 'folder', c.label, c.nodeIds.length))}
          {navBtn('agent-shared', 'folder', t('memory.nav.agentShared'), agentSharedCount)}
        </div>
      </nav>

      <div className={css.sidebarFoot}>
        {collapsed ? (
          <Tooltip label={t('memory.nav.settings')} side="right">
            <button
              type="button"
              className={css.navItem}
              aria-label={t('memory.nav.settings')}
              onClick={() => { selectionStore.setSettingsOpen(true) }}
            >
              <span className={css.navIcon}><LucideIcon name="settings" size={16} /></span>
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={css.navItem}
            onClick={() => { selectionStore.setSettingsOpen(true) }}
          >
            <span className={css.navIcon}><LucideIcon name="settings" size={16} /></span>
            <span className={css.navLabel}>{t('memory.nav.settings')}</span>
          </button>
        )}
      </div>
    </aside>
  )
}
