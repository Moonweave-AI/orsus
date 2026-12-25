/**
 * The menu behind the tab strip's add control: the tool tabs with their keys, splitting, maximizing and separate windows.
 * @module @moonweaveai/orsus-client-ui-sidebar-right/client/shell/AddMenu
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import {
  IconArrowLeftOutlineRegular, IconBrowseOutlineRegular, IconChevronDownOutlineRegular, IconCompareSplitOutlineRegular,
  IconPlusOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { GUIDE_KIND } from '../contract/seed.ts'
import type { SidebarRightTabDefinition } from '../tab-registry.ts'
import css from './AddMenu.module.css'

/** A tool with a numbered shortcut. */
export type ToolKind = 'browser' | 'files' | 'terminal' | 'side-chat' | 'artifacts'

/** Tool kinds listed first, in this order; their shortcuts are Primary+Alt and the digit. */
export const TOOL_DIGITS: Readonly<Record<ToolKind, string>> = {
  browser: '2', files: '3', terminal: '4', 'side-chat': '5', artifacts: '6',
}

/** What the menu acts on. */
export interface AddMenuProps extends PropsLocale<'sidebarRight'> {
  readonly types: readonly SidebarRightTabDefinition[]
  readonly shortcuts: readonly ShortcutCatalogEntry[]
  /** Why the pane cannot split; a second pane already present is not a reason. */
  readonly blocked: 'width' | undefined
  /** Whether two docked panes exist, and whether this menu's pane is maximized; undefined with one pane. */
  readonly maximized: boolean | undefined
  /** Open a tool in this pane, or in the other or a new one when `split`. */
  readonly open: (kind: string, split: boolean) => void
  readonly toggleMaximized: () => void
  /** Whether the pane's tool is shown in its own window, and the command that moves it; undefined for a tool that stays in the panel. */
  readonly toolWindow: { readonly open: boolean; readonly toggle: () => void } | undefined
}

/** The items that the arrow keys visit. */
const ENABLED_ITEMS = '[role="menuitem"]:enabled'

/** The listed tools: New tab, the tools with a digit in digit order, then every other type with a guide entry. */
function tools(types: readonly SidebarRightTabDefinition[]) {
  const listed = types.flatMap((type) => {
    const entry = type.guide?.[0]
    return entry === undefined || type.kind === GUIDE_KIND ? [] : [{ kind: type.kind, entry }]
  })
  const rank = (kind: string, order: number): number => Number((TOOL_DIGITS as Readonly<Record<string, string>>)[kind] ?? 100 + order)
  return listed.sort((a, b) => rank(a.kind, a.entry.order) - rank(b.kind, b.entry.order))
}

/**
 * Render the menu's items.
 * @param props - registered tab types, keys and pane actions.
 * @returns the items, or the tool list for a split.
 */
export function AddMenu({
  types, shortcuts, blocked, maximized, open, toggleMaximized, toolWindow, t,
}: AddMenuProps): ReactNode {
  const [splitting, setSplitting] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  // The surrounding menu is placed one layout pass after it mounts, and an unplaced element cannot take focus.
  useEffect(() => {
    const timer = setTimeout(() => { menu.current?.querySelector<HTMLButtonElement>(ENABLED_ITEMS)?.focus() })
    return () => { clearTimeout(timer) }
  }, [splitting])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(ENABLED_ITEMS)]
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus()
  }
  const rows = [
    { kind: GUIDE_KIND, title: t('tab.guide.title'), Icon: IconPlusOutlineRegular },
    ...tools(types).map(({ kind, entry }) => ({ kind, title: entry.title(), Icon: entry.icon ?? IconPlusOutlineRegular })),
  ]
  return (
    <div ref={menu} className={css.menu} onKeyDown={onKeyDown}>
      {splitting && (
        <button type="button" role="menuitem" className={css.item} onClick={() => { setSplitting(false) }}>
          <IconArrowLeftOutlineRegular size={14} />
          <span>{t('menu.split')}</span>
        </button>
      )}
      {rows.map(({ kind, title, Icon }) => {
        const keys = shortcuts.find(entry => entry.id === `pane.open.${kind}`)
        return (
          <button key={kind} type="button" role="menuitem" className={css.item} data-sidebar-right-add={kind}
            aria-keyshortcuts={keys?.aria} onClick={(event) => { open(kind, splitting || event.shiftKey) }}>
            <Icon size={16} />
            <span>{title}</span>
            {!splitting && keys !== undefined && keys.keys.length > 0 && <kbd aria-hidden="true">{keys.keys.join('')}</kbd>}
          </button>
        )
      })}
      {!splitting && (
        <>
          <hr />
          <button type="button" role="menuitem" className={css.item} data-sidebar-right-add-split
            disabled={blocked !== undefined} onClick={() => { setSplitting(true) }}>
            <IconCompareSplitOutlineRegular size={16} />
            <span>{t('menu.split')}{blocked !== undefined && <small>{t('command.width')}</small>}</span>
            <IconChevronDownOutlineRegular size={14} />
          </button>
          {maximized !== undefined && (
            <button type="button" role="menuitem" className={css.item} data-sidebar-right-add-maximize onClick={toggleMaximized}>
              <IconCompareSplitOutlineRegular size={16} />
              <span>{t(maximized ? 'menu.restore' : 'menu.maximize')}</span>
            </button>
          )}
          {toolWindow !== undefined && (
            <button type="button" role="menuitem" className={css.item} data-sidebar-right-add-window onClick={toolWindow.toggle}>
              <IconBrowseOutlineRegular size={16} />
              <span>{t(toolWindow.open ? 'menu.windowReturn' : 'menu.window')}</span>
            </button>
          )}
        </>
      )}
    </div>
  )
}
