/** Mount the registered rule review card for a settled creator turn. */

import type { HostObservable, InjectFace, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { AutomationRuleSource } from './automation-rules.ts'

interface RuleProposalInjected {
  readonly hooks: { readonly ruleProvider: HostObservable<AutomationRuleSource | undefined> }
}

/**
 * Dispatch the rule review to its provider for a completed, native creator reply.
 * @param props - turn, Session projection, and provider registry supplied by the slot.
 * @returns the review card when the rule creator logged a proposal and its provider is mounted.
 */
export function RuleProposalTurn(props: PropsRuntime<'conversation.chat.turnTail'> & InjectFace<RuleProposalInjected>) {
  const preset = props.useProjection('agentPreset')
  const provider = props.useRuleProvider(source => source)
  const seq = props.turn.data.get('schedule-created')?.proposalSeq
  if (preset !== 'automation-rule' || props.turn.end?.data.reason.kind !== 'completed'
    || seq === undefined || provider?.Proposal === undefined) return null
  return <provider.Proposal key={`${props.sessionId}:${seq}`} sessionId={props.sessionId} seq={seq} />
}
