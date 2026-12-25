/** Icon button for the search that the Session search shortcut opens, used where the sidebar is collapsed. */
import { Button, IconSearchOutlineRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { SidebarSearchEntry } from './contract/slots.ts'

/** Props of the collapsed-sidebar search button. */
export interface SearchButtonProps {
  /** Wording of the search; the button is absent while no search is registered. */
  readonly entry: SidebarSearchEntry | undefined
  /** Effective binding of the Session search command. */
  readonly shortcut: ShortcutCatalogEntry | undefined
  readonly openSearch: () => void
  /** Geometry of the seat the button sits in. */
  readonly className: string | undefined
}

/**
 * Open the search with the same name, hint and shortcut as the open sidebar.
 * @param props - wording, shortcut, action and seat class.
 * @returns the button, or `null` without a registered search.
 */
export function SearchButton({ entry, shortcut, openSearch, className }: SearchButtonProps) {
  if (entry === undefined) return null
  return (
    <Tooltip label={entry.tooltip()} shortcutKeys={shortcut?.keys} delayMs={500}>
      <Button size="sm" className={className} aria-label={entry.label()} aria-keyshortcuts={shortcut?.aria}
        data-sidebar-search onClick={openSearch}>
        <IconSearchOutlineRegular size={16} />
      </Button>
    </Tooltip>
  )
}
