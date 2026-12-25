// @vitest-environment jsdom
/** The workspace's section rail, its overflow commands and the empty client list in settings. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { MemorySettingsDialog } from '../src/client/memory/components/MemorySettingsDialog.tsx'
import { MemorySidebar } from '../src/client/memory/components/MemorySidebar.tsx'
import { MemoryHeader } from '../src/client/memory/page/MemoryHeader.tsx'
import { useMemoryEngineSettings } from '../src/client/memory/state/engine-settings.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.platform
})

const t: KnowledgeTranslate = key => en[key as KnowledgeKey] ?? key

describe('MemorySidebar', () => {
  it('keeps every section and command reachable by name when collapsed', () => {
    const onSelectSection = vi.fn()
    const onOpenPalette = vi.fn()
    const onOpenSettings = vi.fn()
    const onToggleCollapsed = vi.fn()
    const view = (collapsed: boolean) => (
      <MemorySidebar t={t} collapsed={collapsed} section="all" allCount={3} recentCount={0} pinnedCount={0} reviewCount={1}
        entityCount={0} sourceCount={0} layerCounts={{ global: 0, space: 3, project: 0, agent: 0, session: 0 }} communities={[]}
        onToggleCollapsed={onToggleCollapsed} onSelectSection={onSelectSection} onOpenPalette={onOpenPalette}
        onOpenSettings={onOpenSettings} />
    )
    const rail = render(view(true))
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.review'] }))
    expect(onSelectSection).toHaveBeenCalledWith('review')
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.search'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.expand'] }))
    expect([onOpenPalette, onOpenSettings, onToggleCollapsed].map(call => call.mock.calls.length)).toEqual([1, 1, 1])
    document.documentElement.dataset.platform = 'darwin'
    rail.rerender(view(false))
    expect(screen.getByRole('button', { name: en['memory.nav.search'] }).textContent).toContain('⌘')
    expect(screen.getByRole('button', { name: en['memory.nav.collapse'] })).toBeTruthy()
  })
})

describe('MemoryHeader', () => {
  it('keeps the page actions on every tab and says when recent chats are being saved', () => {
    const actions = {
      onAdd: vi.fn(), onSettings: vi.fn(), onSearch: vi.fn(), onHistory: vi.fn(), onSync: vi.fn(), onConsolidate: vi.fn(),
      onExport: vi.fn(), onFlushSession: vi.fn(),
    }
    const onSelectTab = vi.fn()
    const view = render(<MemoryHeader t={t} tab="all" onSelectTab={onSelectTab} actions={{ ...actions, flushingSession: false }} />)
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] }))
    expect(onSelectTab).toHaveBeenCalledWith('map')
    const open = () => { fireEvent.click(screen.getByRole('button', { name: en['memory.toolbar.more'] })) }
    const choose = (name: string) => { open(); fireEvent.click(screen.getByRole('menuitem', { name })) }
    choose(en['memory.toolbar.searchPalette'])
    choose(en['memory.toolbar.flushSession'])
    choose(en['memory.tab.history'])
    choose(en['memory.toolbar.exportMarkdown'])
    expect([actions.onSearch, actions.onFlushSession, actions.onHistory].map(call => call.mock.calls.length)).toEqual([1, 1, 1])
    expect(actions.onExport).toHaveBeenCalledWith('markdown')
    view.rerender(<MemoryHeader t={t} tab="summary" onSelectTab={onSelectTab} actions={{ ...actions, flushingSession: true }} />)
    open()
    expect(screen.getByRole('menuitem', { name: en['memory.toolbar.flushingSession'] })).toBeTruthy()
  })
})

function ClientSettings() {
  const engine = useMemoryEngineSettings({
    port: makeStubKnowledgePort(), lease: new AbortController().signal, active: false, t, showToast: vi.fn(), onStorageChanged: vi.fn(),
  })
  return (
    <MemorySettingsDialog t={t} open engine={engine} clientAcls={[]}
      onClose={vi.fn()} onSyncWorkspace={vi.fn()}
      onConsolidate={vi.fn()} onExport={vi.fn()} onSetClientAcl={vi.fn()} />
  )
}

describe('MemorySettingsDialog', () => {
  it('says when no client has asked for access', () => {
    render(<ClientSettings />)
    fireEvent.click(screen.getByRole('tab', { name: en['memory.settings.tabClients'] }))
    expect(screen.getByText(en['memory.settings.clientsEmpty'])).toBeTruthy()
  })
})
