/** Header paths of this package's pages and side peeks, and the identifiers of the peek kinds it owns. */
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'

/** Peek kind that shows one task from the Planner's read. */
export const PLANNER_TASK_PEEK = brandString<PeekKind>('planner-task')
/** Peek kind that shows one project milestone. */
export const PLANNER_MILESTONE_PEEK = brandString<PeekKind>('planner-milestone')

/**
 * Address one entity of a peek kind owned by this package.
 * @param value - the entity's own identity.
 * @returns the identity within its kind.
 */
export function peekId(value: string): PeekId {
  return brandString<PeekId>(value)
}

/** Localized names of a page's navigation group and the page itself. */
export interface PageLabels {
  /** Absent for a page that stands alone, whose own name then titles the bar. */
  readonly group?: string
  readonly panel: string
}

/** The entity a page currently shows in detail. */
export interface DetailCrumb {
  readonly id: string
  readonly label: string
  /** Return to the page. */
  readonly close: () => void
}

/** Append the open detail until the returned disposer runs. */
export type ShowDetailCrumb = (detail: DetailCrumb) => () => void

/**
 * Register one page's header path.
 * @param ctx - Client Context that owns the registration.
 * @param panelId - the page's main panel.
 * @param labels - read the localized group and page names.
 * @returns the command that appends an open detail.
 */
export function registerPagePath(ctx: Context, panelId: MainPanelId, labels: () => PageLabels): ShowDetailCrumb {
  let open: DetailCrumb | undefined
  const derive = (): readonly Crumb[] => {
    const copy = labels()
    const detail = open
    return [
      ...(copy.group === undefined ? [] : [{ id: `${panelId}:group`, label: copy.group }]),
      { id: panelId, label: copy.panel, ...(detail === undefined ? {} : { select: detail.close }) },
      ...(detail === undefined ? [] : [{ id: `${panelId}:${detail.id}`, label: detail.label }]),
    ]
  }
  const store = createSnapshotStore<readonly Crumb[]>(derive())
  const refresh = (): void => { store.set(derive()) }
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(refresh)
    const withdraw = ctx.breadcrumbs.register(panelId, store)
    return () => { stop(); withdraw() }
  }, `client-ui-home-inbox: ${panelId} path`)
  return (detail) => {
    open = detail
    refresh()
    return () => {
      if (open !== detail) return
      open = undefined
      refresh()
    }
  }
}

/** Headings of one peek kind, named once the body has read its entity. */
export interface PeekPaths {
  /**
   * @param id - the previewed entity.
   * @returns its path, stable between changes.
   */
  readonly source: (id: PeekId) => ObservableSnapshot<readonly Crumb[]>
  /** Name an entity after its body has read it. */
  readonly rename: (id: PeekId, title: string) => void
}

/**
 * Create the headings of one peek kind. Entity names are discarded when Space access changes,
 * so a later identity never sees a name read under an earlier one.
 * @param ctx - Client Context that owns the subscriptions.
 * @param labels - read the localized group and owning page names.
 * @param fallback - heading shown until the entity has been read.
 * @returns the path source and the naming command.
 */
export function peekPaths(ctx: Context, labels: () => PageLabels, fallback: () => string): PeekPaths {
  const paths = new Map<PeekId, { title: string | undefined; readonly store: SnapshotStore<readonly Crumb[]> }>()
  const derive = (id: PeekId, title: string | undefined): readonly Crumb[] => {
    const copy = labels()
    return [
      ...(copy.group === undefined ? [] : [{ id: 'group', label: copy.group }]),
      { id: 'panel', label: copy.panel },
      { id: `entity:${id}`, label: title ?? fallback() },
    ]
  }
  const entry = (id: PeekId) => {
    let found = paths.get(id)
    if (found === undefined) {
      found = { title: undefined, store: createSnapshotStore<readonly Crumb[]>(derive(id, undefined)) }
      paths.set(id, found)
    }
    return found
  }
  ctx.effect(() => {
    let revision = ctx.uiSpaceMemberAccess.getSnapshot().revision
    const refresh = (): void => {
      for (const [id, path] of paths) path.store.set(derive(id, path.title))
    }
    const stopLocale = ctx.locale.subscribe(refresh)
    const stopAccess = ctx.uiSpaceMemberAccess.subscribe(() => {
      const next = ctx.uiSpaceMemberAccess.getSnapshot().revision
      if (next === revision) return
      revision = next
      for (const path of paths.values()) path.title = undefined
      refresh()
    })
    return () => { stopLocale(); stopAccess() }
  }, 'client-ui-home-inbox: peek headings')
  return {
    source: id => entry(id).store,
    rename: (id, title) => {
      const path = entry(id)
      if (path.title === title) return
      path.title = title
      path.store.set(derive(id, title))
    },
  }
}
