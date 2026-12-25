/** Hierarchical breadcrumb sources that panel owners derive from their current selection. */
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { MainPanelId, PanelInfo } from './service.ts'

/** One level of a hierarchy, from the page down to the shown entity. */
export interface Crumb {
  /** Identity unique within its path. */
  readonly id: string
  /** Localized label, or the entity's own name. */
  readonly label: string
  /**
   * Open this ancestor through its owner. A crumb without it is plain text.
   * The bar never invokes it on the last crumb.
   */
  readonly select?: () => void | Promise<void>
  /**
   * Omit the shell's leading Space root crumb when this crumb starts the path,
   * because the path is either Space-global or already starts with the Space itself.
   * `'phone'` omits the root with its arrow only in windows up to 600px wide; other paths keep the arrow there.
   */
  readonly omitSpaceRoot?: boolean | 'phone'
}

/** Registration of the breadcrumb path for each main panel. */
export interface IBreadcrumbs {
  /**
   * Supply the path shown while a main panel is selected.
   * @param panelId - registered main key, or null for the Conversation.
   * @param source - the owner's current path; its snapshot is stable between changes, and an empty path hides the bar.
   *   A crumb whose id is `group` or ends in `:group` names a navigation group that the sidebar no longer shows; it is dropped,
   *   so every path starts at the page itself.
   * @returns the disposer that withdraws the source.
   * @throws if the panel already has a source.
   */
  register(panelId: MainPanelId | null, source: ObservableSnapshot<readonly Crumb[]>): () => void
}

const NO_CRUMBS: readonly Crumb[] = []

/** Whether a crumb names a navigation group, which paths no longer include. */
const isGroup = (crumb: Crumb): boolean => crumb.id === 'group' || crumb.id.endsWith(':group')

/** The path without navigation-group crumbs; the same array when it has none. */
function withoutGroups(path: readonly Crumb[]): readonly Crumb[] {
  return path.some(isGroup) ? path.filter(crumb => !isGroup(crumb)) : path
}

/** Projects the selected panel's registered path into one observable. */
export class BreadcrumbRegistry implements IBreadcrumbs {
  private readonly sources = new Map<MainPanelId | null, ObservableSnapshot<readonly Crumb[]>>()
  private readonly path = createSnapshotStore<readonly Crumb[]>(NO_CRUMBS)
  private followed: ObservableSnapshot<readonly Crumb[]> | undefined
  private unfollow: (() => void) | undefined
  private readonly unwatch: () => void
  /** The selected panel's path; empty when it has no source. */
  readonly current: ObservableSnapshot<readonly Crumb[]> = this.path

  /** @param panelInfo - the layout's main-panel selection. */
  constructor(private readonly panelInfo: ObservableSnapshot<PanelInfo>) {
    this.unwatch = panelInfo.subscribe(() => { this.follow() })
  }

  /** Register one panel's source. */
  register(panelId: MainPanelId | null, source: ObservableSnapshot<readonly Crumb[]>): () => void {
    if (this.sources.has(panelId)) {
      throw new Error(`breadcrumbs.register: panel "${panelId ?? 'conversation'}" already has a source`)
    }
    this.sources.set(panelId, source)
    this.follow()
    return () => {
      if (this.sources.get(panelId) !== source) return
      this.sources.delete(panelId)
      this.follow()
    }
  }

  /** Release subscriptions when the layout owner is unloaded. */
  dispose(): void {
    this.unwatch()
    this.sources.clear()
    this.follow()
  }

  private follow(): void {
    const next = this.sources.get(this.panelInfo.getSnapshot().activePanelId)
    if (next === this.followed) return
    this.unfollow?.()
    this.followed = next
    this.unfollow = next?.subscribe(() => { this.path.set(withoutGroups(next.getSnapshot())) })
    this.path.set(next === undefined ? NO_CRUMBS : withoutGroups(next.getSnapshot()))
  }
}
