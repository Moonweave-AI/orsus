/** Side-peek stack: one right-hand preview of another owner's entity over the current panel. */
import type { Branded } from '@moonweaveai/cantilune-brand'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import type { Crumb } from './breadcrumbs.ts'
import type { IRightPanel } from './right-panel.ts'

/** Kind of entity a peek shows; also the `shell.peek` entry key. */
export type PeekKind = Branded<'PeekKind'>

/** Identity of one entity within its peek kind. */
export type PeekId = Branded<'PeekId'>

/** One previewed entity. */
export interface PeekTarget {
  readonly kind: PeekKind
  readonly id: PeekId
}

/** The owner's commands and heading data for one peek kind. */
export interface PeekDefinition {
  /**
   * Hierarchy shown in the peek header, as plain text.
   * @param id - the previewed entity.
   * @returns an observable whose snapshot is stable between changes.
   */
  crumbs(id: PeekId): ObservableSnapshot<readonly Crumb[]>
  /**
   * Open the entity as a full page in its owning panel.
   * @param id - the previewed entity.
   * @returns completion; rejection keeps the peek open and reports the failure.
   */
  expand(id: PeekId): void | Promise<void>
}

/** Commands for the side peek, exposed as ctx.sidePeek. */
export interface ISidePeek {
  /**
   * Declare a kind. Its body is a separate `shell.peek` slot entry under the same key.
   * @param kind - the owned kind.
   * @param definition - heading data and the full-page command.
   * @returns the disposer, which also removes that kind's entries from the stack.
   * @throws if the kind is already registered.
   */
  register(kind: PeekKind, definition: PeekDefinition): () => void
  /**
   * Show an entity, pushing it unless it is already on top.
   * @param target - the entity to preview.
   * @returns false when the right side or an unsaved sheet inside the peek refused.
   * @throws if the kind has no definition or no `shell.peek` body.
   */
  open(target: PeekTarget): boolean
  /**
   * Return to the previous entity, closing at the first.
   * @returns false when a sheet inside the peek refused to close.
   */
  back(): boolean
  /**
   * Open the shown entity as a full page and close the peek.
   * @returns completion; rejects with the owner's failure, leaving the peek open.
   */
  expand(): Promise<void>
  /**
   * Close the whole stack.
   * @returns false when a sheet inside the peek refused to close.
   */
  close(): boolean
}

/** What the peek host renders. */
export interface SidePeekView {
  /** The shown entity; absent while the peek is closed. */
  readonly target: PeekTarget | undefined
  /** Stack size; Back is offered above one. */
  readonly depth: number
  /** Identifies the shown stack entry; it stays while entries below it are dropped. */
  readonly occurrence: number
  /** The shown entity's hierarchy. */
  readonly crumbs: readonly Crumb[]
}

const CLOSED: SidePeekView = { target: undefined, depth: 0, occurrence: 0, crumbs: [] }

/** One stacked target and the identity of this visit to it. */
interface PeekEntry {
  readonly target: PeekTarget
  readonly occurrence: number
}

/** Frame-owned peek stack. */
export class SidePeekController implements ISidePeek {
  private readonly definitions = new Map<PeekKind, PeekDefinition>()
  private readonly guards = new Set<() => boolean>()
  private readonly state = createSnapshotStore<SidePeekView>(CLOSED)
  private stack: readonly PeekEntry[] = []
  private visits = 0
  private expanding = 0
  private release: (() => void) | undefined
  private unfollow: (() => void) | undefined
  private dismissing = false
  /** The host's render source. */
  readonly view: ObservableSnapshot<SidePeekView> = this.state

  /**
   * @param rightPanel - the frame's right-side coordinator.
   * @param hasBody - whether `shell.peek` has an entry for a kind.
   */
  constructor(
    private readonly rightPanel: IRightPanel,
    private readonly hasBody: (kind: PeekKind) => boolean,
  ) {}

  /** Declare one kind. */
  register(kind: PeekKind, definition: PeekDefinition): () => void {
    if (this.definitions.has(kind)) throw new Error(`sidePeek.register: kind "${kind}" is already registered`)
    this.definitions.set(kind, definition)
    return () => {
      if (this.definitions.get(kind) !== definition) return
      this.definitions.delete(kind)
      this.retain()
    }
  }

  /** Show or push an entity. */
  open(target: PeekTarget): boolean {
    if (!this.definitions.has(target.kind) || !this.hasBody(target.kind)) {
      throw new Error(`sidePeek.open: kind "${target.kind}" needs a definition and a shell.peek body`)
    }
    const top = this.stack.at(-1)?.target
    if (top === undefined) {
      const release = this.rightPanel.claim('peek', () => this.close())
      if (release === undefined) return false
      this.release = release
    } else if (top.kind === target.kind && top.id === target.id) {
      return true
    } else if (!this.dismissSheets()) {
      return false
    }
    this.visits += 1
    this.show([...this.stack, { target, occurrence: this.visits }])
    return true
  }

  /** Pop one entry. */
  back(): boolean {
    if (this.stack.length < 2) return this.close()
    if (!this.dismissSheets()) return false
    this.show(this.stack.slice(0, -1))
    return true
  }

  /** Hand the shown entity to its owner's full page. */
  async expand(): Promise<void> {
    const target = this.stack.at(-1)?.target
    if (target === undefined || !this.dismissSheets()) return
    const stack = this.stack
    this.expanding += 1
    try {
      // Every stacked kind has a definition: retain() drops entries that lose it.
      await this.definitions.get(target.kind)?.expand(target.id)
    } finally {
      this.expanding -= 1
    }
    // The owner may have replaced this stack while its page opened.
    if (this.stack === stack) this.close()
  }

  /**
   * Close for a main-panel navigation. A full-page command still running keeps
   * the peek, which closes when that command succeeds and reports it otherwise.
   */
  navigated(): void {
    if (this.expanding === 0) this.close()
  }

  /** Close after every inner sheet agrees. */
  close(): boolean {
    if (this.stack.length === 0) return true
    if (!this.dismissSheets()) return false
    this.show([])
    return true
  }

  /** Discard the stack without asking inner sheets, for teardown. */
  reset(): void {
    this.show([])
  }

  /** Drop entries whose definition or body is gone. */
  retain(): void {
    const kept = this.stack.filter(({ target: { kind } }) => this.definitions.has(kind) && this.hasBody(kind))
    if (kept.length !== this.stack.length) this.show(kept)
  }

  /**
   * Ask an inner sheet before the shown body is replaced or removed.
   * @param requestClose - dismisses the sheet and reports whether it closed.
   * @returns the disposer that withdraws the question.
   */
  guard(requestClose: () => boolean): () => void {
    const entry = (): boolean => requestClose()
    this.guards.add(entry)
    return () => { this.guards.delete(entry) }
  }

  private dismissSheets(): boolean {
    if (this.dismissing) return false
    this.dismissing = true
    try {
      // Outermost sheets only, newest first; each asks the dialogs nested in it before itself.
      for (const guard of [...this.guards].reverse()) {
        if (this.guards.has(guard) && !guard()) return false
      }
      return true
    } finally {
      this.dismissing = false
    }
  }

  private show(stack: readonly PeekEntry[]): void {
    this.stack = stack
    if (stack.length === 0) {
      this.release?.()
      this.release = undefined
    }
    this.unfollow?.()
    const target = stack.at(-1)?.target
    const source = target === undefined ? undefined : this.definitions.get(target.kind)?.crumbs(target.id)
    this.unfollow = source?.subscribe(() => { this.publish(source) })
    this.publish(source)
  }

  private publish(source: ObservableSnapshot<readonly Crumb[]> | undefined): void {
    const top = this.stack.at(-1)
    this.state.set(top === undefined || source === undefined
      ? CLOSED
      : { target: top.target, depth: this.stack.length, occurrence: top.occurrence, crumbs: source.getSnapshot() })
  }
}
