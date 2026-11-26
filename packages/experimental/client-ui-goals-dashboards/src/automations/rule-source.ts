/** Rule provider that lists the editor's rules inside the shared Automations page. */
import type { Context } from '@moonweaveai/cordis'
import type {
  AutomationRuleDetailProps, AutomationRuleFeed, AutomationRuleProposalProps, AutomationRuleRow, AutomationRuleSource,
} from '@moonweaveai/dsh-client-ui-schedule/client'
import type { ComponentType } from 'react'
import { compileDraft } from './compile.ts'
import { failureKey, kindLabel, outcomeKey, type AutomationsTranslate } from './model.ts'
import { RETIRED_TRIGGER_KIND } from './vocabulary.ts'
import type { AutomationsPort } from './port.ts'
import type { AutomationCard, EditorLimits } from './types.ts'

/** Inputs of {@link createRuleSource}. */
export interface RuleSourceDeps {
  /** The `automationsPage` Remote namespace. */
  readonly port: AutomationsPort
  /** Verified member state; its signal bounds every read. */
  readonly access: Context['uiSpaceMemberAccess']
  /** Translator of the editor namespace. */
  readonly t: AutomationsTranslate
  /** Member-gated detail editor. */
  readonly Detail: ComponentType<AutomationRuleDetailProps>
  /** Member-gated transcript card for a creator proposal. */
  readonly Proposal?: ComponentType<AutomationRuleProposalProps>
}

/**
 * Project one stored rule onto a list row.
 * A rule is inactive when it is disabled, comes from a legacy trigger that cannot be edited here, uses the
 * retired signal trigger, or has an authorizer who can no longer write its scope page.
 * @param card - stored rule.
 * @param t - translator of the editor namespace.
 * @returns the row the shared list renders.
 */
export function ruleRow(card: AutomationCard, t: AutomationsTranslate): AutomationRuleRow {
  return {
    id: card.id,
    title: card.name,
    summary: () => [kindLabel(t, 'trigger', card.draft.triggerKind), card.scopeTitle].filter(part => part !== '').join(' · '),
    executionSubject: () => t('catalog.ruleEngine'),
    inactive: !card.enabled || card.origin !== 'native' || !card.authorizerActive
      || card.draft.triggerKind === RETIRED_TRIGGER_KIND,
  }
}

/**
 * Build the provider the Automations page lists. Reads start with the first observer and end with the last, and
 * every read carries the member's access signal, so a member who loses access sees the locked notice and no rows.
 * @param deps - Remote port, member access, translator, and detail editor.
 * @returns the provider to register in the page's rule registry.
 */
export function createRuleSource(deps: RuleSourceDeps): AutomationRuleSource {
  const { port, access, t, Detail } = deps
  let feed: AutomationRuleFeed = { status: 'loading' }
  let generation = 0
  let read: AbortController | undefined
  const watching = new Set<() => void>()
  const listeners = new Set<() => void>()
  const publish = (next: AutomationRuleFeed): void => {
    feed = next
    for (const listener of [...listeners]) listener()
  }
  const unavailable = (key: Parameters<AutomationsTranslate>[0]): AutomationRuleFeed => ({
    status: key === 'error.unauthenticated' ? 'locked' : 'failed',
    message: () => t(key),
  })
  const load = (): void => {
    generation += 1
    const mine = generation
    read?.abort()
    const { signal } = access.getSnapshot()
    if (signal === undefined || signal.aborted) {
      read = undefined
      publish(unavailable('error.unauthenticated'))
      return
    }
    const own = new AbortController()
    read = own
    void port.list(AbortSignal.any([signal, own.signal])).then((result) => {
      if (mine !== generation) return
      if (!result.ok) {
        publish(unavailable(failureKey(result.error)))
        return
      }
      const { rules, truncated, canReviewProposals } = result.value
      publish({
        status: 'ready',
        rows: rules.map((card) => {
          const row = ruleRow(card, t)
          const latest = card.latest
          return {
            ...row,
            ...(card.recentRuns === undefined ? {} : { recentRuns: card.recentRuns.map(run => ({
              id: run.id, at: run.startedAt, outcome: run.outcome,
            })) }),
            ...(latest === undefined ? {} : { latestRun: { at: latest.startedAt, outcome: latest.outcome }, latest: () =>
              `${t(outcomeKey(latest.outcome))} · ${new Date(latest.startedAt).toLocaleString()}` }),
            ...(card.editable !== true || compileDraft(card.draft, result.value.limits) === undefined ? {} : {
              setEnabled: (enabled: boolean) => setEnabled(card, enabled, result.value.limits),
            }),
          }
        }),
        ...(canReviewProposals === true ? { canReviewProposals } : {}),
        ...truncated ? { notice: () => t('truncated') } : {},
      })
    }, () => {
      if (mine === generation) publish(unavailable('error.generic'))
    })
  }
  const setEnabled = async (card: AutomationCard, enabled: boolean, limits: EditorLimits): Promise<string | null> => {
    const { signal } = access.getSnapshot()
    if (signal === undefined || signal.aborted) return t('error.unauthenticated')
    const draft = { ...card.draft, enabled, approveExternal: false }
    if (compileDraft(draft, limits) === undefined) return t('error.invalid')
    try {
      const result = await port.save({ id: card.id, expectedRevision: card.revision, draft }, signal)
      if (signal.aborted) return null
      if (listeners.size > 0) load()
      return result.ok ? null : t(failureKey(result.error))
    } catch {
      return signal.aborted ? null : t('error.generic')
    }
  }
  return {
    label: () => t('rules.type'),
    newLabel: () => t('rules.new'),
    subscribe: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1) {
        watching.add(access.subscribe(load))
        load()
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        for (const stop of watching) stop()
        watching.clear()
        generation += 1
        read?.abort()
        read = undefined
      }
    },
    getSnapshot: () => feed,
    refresh: () => { if (listeners.size > 0) load() },
    Detail,
    ...(deps.Proposal === undefined ? {} : { Proposal: deps.Proposal }),
  }
}
