/** Built-in palette items backed by live host operations. */

import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { CommandPaletteKey } from './locales.ts'
import type { PaletteHost, PaletteItem } from './types.ts'

/** Translator for the command-palette dictionary. */
export type PaletteTranslate = (key: CommandPaletteKey) => string

/** Shortcut command ids owned by `ui-workspace`; copied because client packages cannot import another plugin's values. */
const SESSION_NEW = 'session.new' as ShortcutCommandId
/** Maximum Session rows one query adds to the search section. */
const SESSION_RESULT_LIMIT = 8
const SIDEBAR_TOGGLE = 'sidebar.left.toggle' as ShortcutCommandId
const SCREEN_USE = 'screen.use' as ShortcutCommandId

/**
 * Build the navigate, create and command items the host can currently serve.
 * @param host - live host operations.
 * @param t - palette translator.
 * @returns items for each host operation that exists.
 */
export function createBuiltinItems(host: PaletteHost, t: PaletteTranslate): readonly PaletteItem[] {
  const items: PaletteItem[] = []
  const { selectPanel, startSession, toggleSidebar, useScreen } = host
  if (selectPanel !== undefined) {
    for (const panel of host.panels?.() ?? []) {
      items.push({
        id: `navigate:${panel.id}`,
        title: panel.label,
        section: 'navigate',
        keywords: [panel.id],
        shortcutId: `sidebar.jump.${panel.id}` as ShortcutCommandId,
        ...(panel.renderIcon === undefined ? {} : { renderIcon: panel.renderIcon }),
        onSelect: () => { selectPanel(panel.id) },
      })
    }
    items.push({
      id: 'navigate:conversation',
      title: t('item.navigate.conversation'),
      description: t('item.navigate.conversation.desc'),
      section: 'navigate',
      keywords: ['conversation', 'chat'],
      onSelect: () => { selectPanel(null) },
    })
  }
  if (startSession !== undefined) {
    items.push({
      id: 'create:session',
      title: t('item.create.session'),
      description: t('item.create.session.desc'),
      section: 'create',
      keywords: ['new session', 'new chat'],
      shortcutId: SESSION_NEW,
      onSelect: () => { startSession() },
    })
  }
  if (toggleSidebar !== undefined) {
    items.push({
      id: 'command:sidebar',
      title: t('item.command.sidebar'),
      description: t('item.command.sidebar.desc'),
      section: 'commands',
      keywords: ['sidebar', 'navigation panel'],
      shortcutId: SIDEBAR_TOGGLE,
      onSelect: () => { toggleSidebar() },
    })
  }
  if (useScreen !== undefined) {
    items.push({
      id: 'command:use-screen',
      title: t('item.command.useScreen'),
      description: t('item.command.useScreen.desc'),
      section: 'commands',
      keywords: [
        'screen', 'use my screen', 'full screen', 'computer use', 'desktop',
        '屏幕', '使用我的屏幕', '全屏', '电脑操作',
      ],
      shortcutId: SCREEN_USE,
      onSelect: () => useScreen(),
    })
  }
  return items
}

/**
 * Find Sessions whose title contains the query, newest first as supplied by the host.
 * @param host - live host operations.
 * @param query - trimmed query text.
 * @param t - palette translator.
 * @returns at most eight Session items.
 */
export function searchSessions(host: PaletteHost, query: string, t: PaletteTranslate): readonly PaletteItem[] {
  const { openSession } = host
  if (openSession === undefined) return []
  const needle = query.toLowerCase()
  return (host.sessions?.() ?? [])
    .filter(session => session.title.toLowerCase().includes(needle))
    .slice(0, SESSION_RESULT_LIMIT)
    .map(session => ({
      id: `search:session:${session.id}`,
      title: session.title,
      description: t('item.search.session.desc'),
      section: 'search' as const,
      onSelect: () => { openSession(session.id) },
    }))
}
