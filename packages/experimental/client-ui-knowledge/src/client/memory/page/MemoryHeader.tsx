/** Page title, the Summary, All and Map tabs and the page actions, which stay in place on every tab. */
import { useState } from 'react'
import type { ReactElement } from 'react'
import { Button, IconButton, Menu, Tabs, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, memoryGlyph } from '../design/icons.tsx'
import type { UnifiedMemoryTab } from './data.ts'
import css from './Summary.module.css'

/** Actions of the header. */
export interface MemoryHeaderActions {
  readonly onAdd: () => void
  readonly onSettings: () => void
  readonly onSearch: () => void
  readonly onHistory: () => void
  readonly onSync: () => void
  readonly onConsolidate: () => void
  readonly onExport: (format: 'json' | 'markdown') => void
  readonly onFlushSession: () => void
  /** True while recent chats are being saved. */
  readonly flushingSession: boolean
}

/**
 * Render the Memory page header.
 * @param props - translator, the open tab, and the page actions.
 * @returns the header.
 */
export function MemoryHeader({ t, tab, onSelectTab, actions }: {
  readonly t: KnowledgeTranslate
  readonly tab: UnifiedMemoryTab
  readonly onSelectTab: (tab: UnifiedMemoryTab) => void
  readonly actions: MemoryHeaderActions
}): ReactElement {
  const [open, setOpen] = useState(false)
  const items: readonly MenuEntry[] = [
    { id: 'search', label: t('memory.toolbar.searchPalette'), icon: <MemoryIcon name="search" size={14} /> },
    { id: 'history', label: t('memory.tab.history'), icon: <MemoryIcon name="history" size={14} /> },
    { id: 'flush', label: t(actions.flushingSession ? 'memory.toolbar.flushingSession' : 'memory.toolbar.flushSession'), icon: <MemoryIcon name="layers" size={14} /> },
    { id: 'sync', label: t('memory.toolbar.syncNow'), icon: <MemoryIcon name="refresh-cw" size={14} /> },
    { id: 'consolidate', label: t('memory.toolbar.consolidate'), icon: <MemoryIcon name="sparkles" size={14} /> },
    { id: 'json', label: t('memory.toolbar.exportJson'), icon: <MemoryIcon name="download" size={14} /> },
    { id: 'markdown', label: t('memory.toolbar.exportMarkdown'), icon: <MemoryIcon name="doc" size={14} /> },
  ]
  const select = (id: string): void => {
    setOpen(false)
    if (id === 'search') actions.onSearch()
    else if (id === 'history') actions.onHistory()
    else if (id === 'flush') actions.onFlushSession()
    else if (id === 'sync') actions.onSync()
    else if (id === 'consolidate') actions.onConsolidate()
    else if (id === 'json' || id === 'markdown') actions.onExport(id)
  }
  return (
    <header className={css.header} data-memory-header="">
      <h2 className={css.title}>{t('memory.summary.heading')}</h2>
      <Tabs
        ariaLabel={t('memory.page.views')}
        value={tab}
        onChange={(id) => { onSelectTab(id === 'all' || id === 'map' ? id : 'summary') }}
        tabs={[
          { id: 'summary', label: t('memory.tab.summary') },
          { id: 'all', label: t('memory.tab.all') },
          { id: 'map', label: t('memory.tab.map') },
        ]}
      />
      <div className={css.headerActions}>
        <Button size="sm" variant="primary" onClick={actions.onAdd}>
          <MemoryIcon name="plus" size={14} />
          {t('memory.header.add')}
        </Button>
        <IconButton icon={memoryGlyph('settings')} label={t('memory.toolbar.settings')} onClick={actions.onSettings} />
        <Menu
          open={open}
          onClose={() => { setOpen(false) }}
          portal
          align="end"
          items={items}
          onSelect={select}
          anchor={
            <IconButton
              icon={memoryGlyph('more-horizontal')}
              label={t('memory.toolbar.more')}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => { setOpen(o => !o) }}
            />
          }
        />
      </div>
    </header>
  )
}
