/**
 * Registry through which another browser plugin lists rule-based automations
 * inside the Automations page that this package owns.
 *
 * The page shows scheduled tasks from the Host Schedule catalog and, when one
 * provider is registered, that provider's rules in the same list, behind one
 * type filter and one create menu. The provider owns its reads, its permission
 * checks, and its detail editor; this module only holds the provider and lets
 * the page observe it.
 */
import type { ComponentType } from 'react'
import type { SessionId, SessionSeq } from '@moonweaveai/orsus-session/types'

/** One rule as the shared list renders it. */
export interface AutomationRuleRow {
  /** Provider-scoped rule id. */
  readonly id: string
  /** Rule name shown on the row's primary line. */
  readonly title: string
  /**
   * Localized one-line description of the trigger and scope, read on every render so a language change applies.
   * @returns the description in the current language.
   */
  readonly summary: () => string
  /**
   * Name the subject handling the rule, when the provider identifies one.
   * @returns the name in the current language.
   */
  readonly executionSubject?: () => string
  /** Whether the rule is switched off or read-only for the viewer; the page dims it and counts it as Inactive. */
  readonly inactive: boolean
  /**
   * Localized reason a stored-enabled rule can no longer run, such as a retired
   * trigger. The row then shows the reason and `setEnabled` can only turn it off.
   */
  readonly unsupported?: () => string
  /** Revision-checked toggle for an editable native rule. */
  readonly setEnabled?: (enabled: boolean) => Promise<string | null>
  /** Localized outcome of the last visible run, when available. */
  readonly latest?: () => string
  /** Time and outcome of the last visible execution, for catalog metrics. */
  readonly latestRun?: { readonly at: number; readonly outcome: string }
  /** Bounded recent visible executions, most recent first. */
  readonly recentRuns?: readonly AutomationCatalogRun[]
}

/** One authoritative run or delivery receipt as displayed in a catalog row. */
export interface AutomationCatalogRun {
  readonly id: string
  readonly at: number
  readonly outcome: string
}

/** Provider state the shared list renders. */
export type AutomationRuleFeed =
  | { readonly status: 'loading' }
  | {
    readonly status: 'ready'
    readonly rows: readonly AutomationRuleRow[]
    /** The current member can review rule proposals from native conversations. */
    readonly canReviewProposals?: true
    /** Localized notice shown after the rows, for example that the provider listed only part of its rules. */
    readonly notice?: () => string
  }
  /** `message` returns the provider's localized notice; `failed` offers a retry and `locked` does not. */
  | { readonly status: 'failed' | 'locked'; readonly message: () => string }

/** Props of the provider's detail editor, shown in the page's detail pane. */
export interface AutomationRuleDetailProps {
  /** The rule to open, or undefined to create a new one. */
  readonly ruleId: string | undefined
  /** Ask the page to close the detail pane. */
  readonly onClose: () => void
  /** Tell the page that a rule was created, changed, or deleted so the list reads again. */
  readonly onChanged: () => void
  /**
   * Report whether the editor holds unsaved input. While it does, the page
   * refuses to dismiss the drawer; the editor's own `onClose` discards.
   */
  readonly onDirtyChange?: (dirty: boolean) => void
}

/** Exact assistant reply the rule provider's review card reads. */
export interface AutomationRuleProposalProps {
  readonly sessionId: SessionId
  readonly seq: SessionSeq
}

/** The rule provider contributed to the Automations page. */
export interface AutomationRuleSource {
  /**
   * Type label of the provider's rules, shown on the type filter.
   * @returns the label in the current language.
   */
  readonly label: () => string
  /**
   * Label of the create-menu entry that starts a new rule.
   * @returns the label in the current language.
   */
  readonly newLabel: () => string
  /** Review card for a logged rule proposal. Providers without a review card use the editor to create rules. */
  readonly Proposal?: ComponentType<AutomationRuleProposalProps>
  /**
   * Observe the feed. The provider starts reading with the first listener and stops with the last.
   * @param listener - called after each feed change.
   * @returns idempotent unsubscribe.
   */
  readonly subscribe: (listener: () => void) => () => void
  /**
   * Read the current feed; the same object is returned until the feed changes.
   * @returns the current feed.
   */
  readonly getSnapshot: () => AutomationRuleFeed
  /** Read the rules again, keeping the shown rows until the new read settles. */
  readonly refresh: () => void
  /** Detail editor for one rule or a new rule. */
  readonly Detail: ComponentType<AutomationRuleDetailProps>
}

/** Holder of the single registered {@link AutomationRuleSource}. */
export class AutomationRuleRegistry {
  private current: AutomationRuleSource | undefined
  private readonly listeners = new Set<() => void>()

  /**
   * Register the provider for the caller's lifetime; the caller holds the disposer inside its own `ctx.effect`.
   * @param source - the rule provider.
   * @returns idempotent disposer.
   * @throws when another provider is registered, because the page lists one rule provider.
   */
  register(source: AutomationRuleSource): () => void {
    if (this.current !== undefined) throw new Error('scheduleAutomationRules: a rule source is already registered')
    this.current = source
    this.notify()
    return () => {
      if (this.current !== source) return
      this.current = undefined
      this.notify()
    }
  }

  /**
   * Observe the registered provider.
   * @param listener - called when a provider is registered or removed.
   * @returns idempotent unsubscribe.
   */
  readonly subscribe: (listener: () => void) => () => void = (listener) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Read the registered provider.
   * @returns the provider, or undefined while none is registered.
   */
  readonly getSnapshot: () => AutomationRuleSource | undefined = () => this.current

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
