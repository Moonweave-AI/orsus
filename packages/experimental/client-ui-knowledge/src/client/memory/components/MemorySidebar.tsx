/**
 * Collapsible Linear-style left secondary navigation sidebar for the Memory workspace.
 * Scoped strictly to choosing which slice of memory to browse (216px expanded -> 48px compact icon rail).
 */

import type { ReactElement } from 'react'
import { ShortcutKeys, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerLayer } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import type { MemoryGraphCommunity, MemoryNavSection } from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemorySidebar}. */
export interface MemorySidebarProps {
  readonly t: KnowledgeTranslate
  readonly collapsed: boolean
  readonly section: MemoryNavSection
  readonly allCount: number
  readonly modelCount?: number | undefined
  readonly recentCount: number
  readonly pinnedCount: number
  readonly reviewCount: number
  readonly procedureCount?: number | undefined
  readonly entityCount: number
  readonly sourceCount: number
  readonly layerCounts: Readonly<Record<MemoryExplorerLayer, number>>
  readonly communities: readonly MemoryGraphCommunity[]
  readonly onToggleCollapsed: () => void
  readonly onSelectSection: (section: MemoryNavSection) => void
  readonly onOpenPalette: () => void
  readonly onOpenSettings: () => void
}

const SCOPE_LAYERS: readonly { readonly layer: MemoryExplorerLayer; readonly key: KnowledgeKey; readonly icon: MemoryIconName }[] = [
  { layer: 'global', key: 'memory.layer.global', icon: 'user' },
  { layer: 'space', key: 'memory.layer.space', icon: 'globe' },
  { layer: 'project', key: 'memory.layer.project', icon: 'folder-kanban' },
  { layer: 'agent', key: 'memory.layer.agent', icon: 'bot' },
  { layer: 'session', key: 'memory.layer.session', icon: 'clock' },
]

function paletteShortcutKeys(): readonly string[] {
  const platform = typeof navigator === 'undefined' ? '' : (navigator.platform || navigator.userAgent)
  return /mac|iphone|ipad|ipod/i.test(platform) ? ['⌘', 'K'] : ['Ctrl', '+', 'K']
}

/**
 * Render the collapsible left navigation rail for Memory sections, scopes, and topic clusters.
 * @param props - counts, active section, collapse state, and selection handlers.
 * @returns sidebar navigation element.
 */
export function MemorySidebar({
  t,
  collapsed,
  section,
  allCount,
  modelCount,
  recentCount,
  pinnedCount,
  reviewCount,
  procedureCount,
  entityCount,
  sourceCount,
  layerCounts,
  communities,
  onToggleCollapsed,
  onSelectSection,
  onOpenPalette,
  onOpenSettings,
}: MemorySidebarProps): ReactElement {
  const renderNavBtn = (
    id: MemoryNavSection,
    icon: MemoryIconName,
    label: string,
    count?: number,
    highlightCount = false,
  ): ReactElement => {
    const active = section === id
    const btn = (
      <button
        key={id}
        type="button"
        className={css.navItem}
        data-active={active || undefined}
        data-memory-nav={id}
        aria-current={active ? 'page' : undefined}
        aria-label={collapsed ? label : undefined}
        onClick={() => { onSelectSection(id) }}
      >
        <span className={css.navIcon}><MemoryIcon name={icon} size={15} /></span>
        <span className={css.navLabel}>{label}</span>
        {count !== undefined && count > 0 && (
          <span className={highlightCount ? `${css.navCount} ${css.navCountAlert}` : css.navCount}>
            {count.toLocaleString()}
          </span>
        )}
      </button>
    )
    return collapsed ? <Tooltip key={id} label={label} side="right">{btn}</Tooltip> : btn
  }

  return (
    <aside
      className={css.sidebar}
      data-collapsed={collapsed || undefined}
      aria-label={t('memory.nav.workspace')}
    >
      <div className={css.sidebarHead}>
        <div className={css.sidebarBrand}>
          <MemoryIcon name="brain-circuit" size={16} />
          <span>{t('memory.title')}</span>
        </div>
        <Tooltip label={collapsed ? t('memory.nav.expand') : t('memory.nav.collapse')} side="right">
          <button
            type="button"
            className={css.iconBtnSm}
            aria-label={collapsed ? t('memory.nav.expand') : t('memory.nav.collapse')}
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            <MemoryIcon name={collapsed ? 'panel-left-open' : 'panel-left-close'} size={15} />
          </button>
        </Tooltip>
      </div>

      <div className={css.sidebarSearchWrap}>
        {collapsed ? (
          <Tooltip label={t('memory.nav.search')} shortcutKeys={paletteShortcutKeys()} side="right" portal>
            <button
              type="button"
              className={css.sidebarSearch}
              aria-label={t('memory.nav.search')}
              onClick={onOpenPalette}
            >
              <MemoryIcon name="search" size={15} />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={css.sidebarSearch}
            aria-label={t('memory.nav.search')}
            onClick={onOpenPalette}
          >
            <MemoryIcon name="search" size={14} />
            <span className={css.sidebarSearchLabel}>{t('memory.nav.search')}</span>
            <ShortcutKeys keys={paletteShortcutKeys()} className={css.kbd} />
          </button>
        )}
      </div>

      <nav className={css.sidebarScroll} aria-label={t('memory.nav.workspace')}>
        <div className={css.navGroup}>
          <div className={css.navGroupLabel}>{t('memory.nav.workspace')}</div>
          {renderNavBtn('all', 'layers', t('memory.nav.all'), allCount)}
          {renderNavBtn('models', 'sparkles', t('memory.nav.models'), modelCount)}
          {renderNavBtn('recent', 'clock', t('memory.nav.recent'), recentCount)}
          {renderNavBtn('pinned', 'pin', t('memory.nav.pinned'), pinnedCount)}
          {renderNavBtn('review', 'inbox', t('memory.nav.review'), reviewCount, reviewCount > 0)}
          {renderNavBtn('procedures', 'code', t('memory.nav.procedures'), procedureCount)}
          {renderNavBtn('entities', 'network', t('memory.nav.entities'), entityCount)}
          {renderNavBtn('sources', 'doc', t('memory.nav.sources'), sourceCount)}
        </div>

        <div className={css.navGroup}>
          <div className={css.navGroupLabel}>{t('memory.nav.scopes')}</div>
          {SCOPE_LAYERS.map(item =>
            renderNavBtn(`layer:${item.layer}`, item.icon, t(item.key), layerCounts[item.layer]),
          )}
        </div>

        {communities.length > 0 && (
          <div className={css.navGroup}>
            <div className={css.navGroupLabel}>{t('memory.nav.clusters')}</div>
            {communities.slice(0, 10).map(comm =>
              renderNavBtn(`comm:${comm.id}`, 'folder', comm.label, comm.factCount),
            )}
          </div>
        )}
      </nav>

      <div className={css.sidebarFoot}>
        {collapsed ? (
          <Tooltip label={t('memory.nav.settings')} side="right">
            <button
              type="button"
              className={css.navItem}
              aria-label={t('memory.nav.settings')}
              onClick={onOpenSettings}
            >
              <span className={css.navIcon}><MemoryIcon name="settings" size={15} /></span>
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            className={css.navItem}
            aria-label={t('memory.nav.settings')}
            onClick={onOpenSettings}
          >
            <span className={css.navIcon}><MemoryIcon name="settings" size={15} /></span>
            <span className={css.navLabel}>{t('memory.nav.settings')}</span>
          </button>
        )}
      </div>
    </aside>
  )
}
