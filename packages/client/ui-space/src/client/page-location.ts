/** Display paths use only pages visible to the current reader. */
type LocatedPage = { readonly id: string; readonly title: string; readonly parentId: string | null }

/**
 * Read a page's workspace-relative display path without disclosing hidden ancestors.
 * @param pages - authorized page catalog.
 * @param pageId - target page.
 * @returns slash-separated visible titles; an ellipsis marks an unavailable ancestor.
 */
export function spacePagePath(pages: readonly LocatedPage[], pageId: string): string {
  const catalog = new Map(pages.map(page => [page.id, page]))
  const titles: string[] = [], visited = new Set<string>()
  let id: string | null = pageId
  while (id !== null) {
    const page = catalog.get(id)
    if (page === undefined || visited.has(id)) { titles.unshift('…'); break }
    visited.add(id)
    titles.unshift(page.title)
    id = page.parentId
  }
  return titles.join(' / ')
}
