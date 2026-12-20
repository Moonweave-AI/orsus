/**
 * Calm single-column 3-tab top navigation for the Memory workspace (`Remembered` / `Needs review` / `History`).
 * Replaces the legacy 216px left sidebar while keeping every slice, scope, cluster, search, and settings control reachable.
 */

import type { ReactElement } from 'react'
import { ShortcutKeys, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerLayer } from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import type { MemoryGraphCommunity, MemoryNavSection } from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryTopNav}. */
export interface MemoryTopNavProps {
  readonly t: KnowledgeTranslate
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
 * Render the calm Design Lab v7 3-tab header and horizontal filter chip strip (zero left sidebar).
 * @param props - Counts, active section, and navigation/palette/settings handlers.
 * @returns Header navigation element inside the centered Memory column.
 */
export function MemoryTopNav({
  t,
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
  onSelectSection,
  onOpenPalette,
  onOpenSettings,
}: MemoryTopNavProps): ReactElement {
  const activeTab: 'remembered' | 'review' | 'history' = section === 'review'
    ? 'review'
    : section === 'sources'
      ? 'history'
      : 'remembered'

  const renderChip = (
    id: MemoryNavSection,
    icon: MemoryIconName,
    label: string,
    count?: number,
  ): ReactElement => {
    const active = section === id
    return (
      <button
        key={id}
        type="button"
        className={css.chipBtn}
        data-active={active || undefined}
        data-memory-nav={id}
        aria-pressed={active}
        onClick={() => { onSelectSection(id) }}
      >
        <MemoryIcon name={icon} size={13} />
        <span>{label}</span>
        {count !== undefined && count > 0 && (
          <span className={css.chipCount}>{count.toLocaleString()}</span>
        )}
      </button>
    )
  }

  return (
    <div className={css.topNav} data-memory-top-nav="">
      <div className={css.topNavHead}>
        <div className={css.topNavTitleGroup}>
          <MemoryIcon name="brain-circuit" size={16} />
          <span className={css.topNavBrand}>{t('memory.title')}</span>
        </div>
        <div className={css.topNavActions}>
          <button
            type="button"
            className={css.topSearchBtn}
            aria-label={t('memory.nav.search')}
            onClick={onOpenPalette}
          >
            <MemoryIcon name="search" size={14} />
            <span className={css.topSearchLabel}>{t('memory.nav.search')}</span>
            <ShortcutKeys keys={paletteShortcutKeys()} className={css.kbd} />
          </button>
          <Tooltip label={t('memory.nav.settings')} side="bottom" portal>
            <button
              type="button"
              className={`${css.toolBtn} ${css.toolBtnIcon}`}
              aria-label={t('memory.nav.settings')}
              onClick={onOpenSettings}
            >
              <MemoryIcon name="settings" size={15} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className={css.tabRow} role="tablist" aria-label={t('memory.nav.workspace')} data-memory-ia="three-tab">
        <button
          type="button"
          role="tab"
          className={css.tabBtn}
          aria-selected={activeTab === 'remembered'}
          data-active={activeTab === 'remembered' || undefined}
          data-memory-tab="remembered"
          data-memory-nav="all"
          onClick={() => { onSelectSection('all') }}
        >
          <span>{t('memory.tab.remembered')}</span>
          {allCount > 0 && <span className={css.chipCount}>{allCount.toLocaleString()}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className={css.tabBtn}
          aria-selected={activeTab === 'review'}
          data-active={activeTab === 'review' || undefined}
          data-memory-tab="review"
          data-memory-nav="review"
          onClick={() => { onSelectSection('review') }}
        >
          <span>{t('memory.tab.needsReview')}</span>
          {reviewCount > 0 && <span className={`${css.chipCount} ${css.navCountAlert}`}>{reviewCount.toLocaleString()}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className={css.tabBtn}
          aria-selected={activeTab === 'history'}
          data-active={activeTab === 'history' || undefined}
          data-memory-tab="history"
          data-memory-nav="sources"
          onClick={() => { onSelectSection('sources') }}
        >
          <span>{t('memory.tab.history')}</span>
          {sourceCount > 0 && <span className={css.chipCount}>{sourceCount.toLocaleString()}</span>}
        </button>
      </div>

      {activeTab === 'remembered' && (
        <nav className={css.chipStrip} aria-label={t('memory.nav.scopes')}>
          {renderChip('models', 'sparkles', t('memory.nav.models'), modelCount)}
          {renderChip('recent', 'clock', t('memory.nav.recent'), recentCount)}
          {renderChip('pinned', 'pin', t('memory.nav.pinned'), pinnedCount)}
          {renderChip('procedures', 'code', t('memory.nav.procedures'), procedureCount)}
          {renderChip('entities', 'network', t('memory.nav.entities'), entityCount)}
          {SCOPE_LAYERS.map(item =>
            renderChip(`layer:${item.layer}`, item.icon, t(item.key), layerCounts[item.layer]),
          )}
          {communities.slice(0, 10).map(comm =>
            renderChip(`comm:${comm.id}`, 'folder', comm.label, comm.factCount),
          )}
        </nav>
      )}
    </div>
  )
}
