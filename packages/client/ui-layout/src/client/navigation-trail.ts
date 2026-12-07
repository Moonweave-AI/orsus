/** Restorable destinations in one application's navigation history. */
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/cantilune-client-store'

/** A page or detail whose owner can restore the original selection. */
export interface NavigationDestination {
  readonly id: string
  readonly label: string
  /** Reopen the selected entity through its owning controller. */
  readonly restore: () => void | Promise<void>
}

interface DialogDestination {
  readonly id: string
  readonly parentId: string | undefined
  label: string
  readonly dismiss: () => boolean
}

/** Visible dialogs in stacking order and the result of the latest dialog return. */
export interface DialogTrailSnapshot {
  readonly entries: readonly Pick<DialogDestination, 'id' | 'label'>[]
  readonly blocked: boolean
}

/** A breadcrumb selected from inside a dialog. */
export type DialogTrailTarget =
  | { readonly kind: 'dialog'; readonly id: string }
  | { readonly kind: 'page'; readonly id?: string }

/** Observable, root-owned contextual return history. */
export class NavigationTrail {
  private readonly entries = createSnapshotStore<readonly NavigationDestination[]>([])
  private readonly dialogs = new Map<string, DialogDestination>()
  private readonly dialogState = createSnapshotStore<DialogTrailSnapshot>({ entries: [], blocked: false })
  /** Observable path of committed dialogs. */
  readonly dialogTrail: ObservableSnapshot<DialogTrailSnapshot> = {
    getSnapshot: () => this.dialogState.getSnapshot(),
    subscribe: listener => this.dialogState.subscribe(listener),
  }
  /**
   * Read the current path.
   * @returns The stable snapshot until history changes.
   */
  readonly getSnapshot: () => readonly NavigationDestination[] = () => this.entries.getSnapshot()
  /**
   * Observe path changes.
   * @param listener - Change callback.
   * @returns Unsubscribe function.
   */
  readonly subscribe: (listener: () => void) => () => void = listener => this.entries.subscribe(listener)
  private restoration: { readonly id: string; invoking: boolean } | undefined
  private dismissing = false

  /**
   * Track a committed dialog until its native close or teardown.
   * @param id - dialog instance identity.
   * @param label - current dialog title.
   * @param dismiss - request close and report whether the dialog closed.
   * @param parentId - enclosing dialog, including when both commit together.
   * @returns The lifetime disposer for this occurrence.
   */
  registerDialog(id: string, label: string, dismiss: () => boolean, parentId?: string): () => void {
    const dialog = { id, label, dismiss, parentId }
    this.dialogs.set(id, dialog)
    this.publishDialogs()
    return () => { this.removeDialog(dialog) }
  }

  /**
   * Update a committed dialog title in place.
   * @param id - dialog instance identity.
   * @param label - new title.
   */
  renameDialog(id: string, label: string): void {
    const dialog = this.dialogs.get(id)
    if (dialog === undefined || dialog.label === label) return
    dialog.label = label
    this.publishDialogs(this.dialogState.getSnapshot().blocked)
  }

  /**
   * Close intervening dialogs from top to bottom before restoring a page.
   * @param target - previous dialog, current page, or previously visited page.
   */
  async returnFromDialog(target: DialogTrailTarget): Promise<void> {
    if (this.dismissing || this.restoration !== undefined) return
    if (target.kind === 'page' && target.id !== undefined && !this.entries.getSnapshot().some(entry => entry.id === target.id)) return
    const dialogs = this.orderedDialogs()
    const index = target.kind === 'dialog' ? dialogs.findIndex(dialog => dialog.id === target.id) : -1
    if (target.kind === 'dialog' && index < 0) return
    this.dismissing = true
    try {
      for (const dialog of dialogs.slice(index + 1).reverse()) {
        if (this.dialogs.get(dialog.id) !== dialog) continue
        if (!dialog.dismiss() && this.dialogs.get(dialog.id) === dialog) {
          this.publishDialogs(true)
          return
        }
        this.removeDialog(dialog)
      }
      this.publishDialogs()
      if (target.kind === 'page' && target.id !== undefined) await this.returnTo(target.id)
    } catch (_error: unknown) {
      this.publishDialogs(true)
    } finally {
      this.dismissing = false
    }
  }

  private orderedDialogs(): DialogDestination[] {
    const result: DialogDestination[] = []
    const byParent = new Map<string | undefined, DialogDestination[]>()
    for (const dialog of this.dialogs.values()) {
      const siblings = byParent.get(dialog.parentId)
      if (siblings === undefined) byParent.set(dialog.parentId, [dialog])
      else siblings.push(dialog)
    }
    const append = (parentId: string | undefined): void => {
      for (const dialog of byParent.get(parentId) ?? []) {
        result.push(dialog)
        append(dialog.id)
      }
    }
    append(undefined)
    return result
  }

  private removeDialog(dialog: DialogDestination): void {
    if (this.dialogs.get(dialog.id) !== dialog) return
    this.dialogs.delete(dialog.id)
    this.publishDialogs()
  }

  private publishDialogs(blocked = false): void {
    this.dialogState.set({
      entries: this.orderedDialogs().map(({ id, label }) => ({ id, label })),
      blocked,
    })
  }

  /** Record a committed selection, collapsing a return to an existing destination.
   * @param destination - stable, namespaced identity, localized title and restoration command.
   * @param replaceId - current destination to replace if it is still the last crumb.
   */
  visit(destination: NavigationDestination, replaceId?: string): void {
    if (this.restoration?.invoking || this.restoration?.id === destination.id) return
    this.restoration = undefined
    const entries = this.entries.getSnapshot()
    const index = entries.findIndex(entry => entry.id === destination.id)
    const end = index >= 0 ? index : replaceId !== undefined && entries.at(-1)?.id === replaceId ? -1 : entries.length
    this.entries.set([...entries.slice(0, end), destination])
    this.clearDialogFailure()
  }

  /**
   * Withdraw a foreground destination after its owner closes it.
   * @param id - identity of the closed destination.
   */
  closeCurrent(id: string): void {
    const entries = this.entries.getSnapshot()
    if (entries.at(-1)?.id !== id) return
    this.entries.set(entries.slice(0, -1))
    this.clearDialogFailure()
  }

  /** Restore a previous selection and remove its descendants after success.
   * @param id - identity of a breadcrumb currently in the trail.
   */
  async returnTo(id: string): Promise<void> {
    const entries = this.entries.getSnapshot()
    const index = entries.findIndex(entry => entry.id === id)
    const entry = entries[index]
    if (entry === undefined || index === entries.length - 1 || this.restoration !== undefined) return
    const restoration = { id, invoking: true }
    this.restoration = restoration
    try {
      const result = entry.restore()
      restoration.invoking = false
      if (result !== undefined) await result
      if (this.restoration === restoration) this.entries.set(entries.slice(0, index + 1))
    } finally {
      if (this.restoration === restoration) this.restoration = undefined
    }
  }

  /** Discard selections when the owning account or plugin lifetime ends. */
  clear(): void {
    this.restoration = undefined
    this.entries.set([])
    this.clearDialogFailure()
  }

  private clearDialogFailure(): void {
    if (this.dialogState.getSnapshot().blocked) this.publishDialogs()
  }
}
