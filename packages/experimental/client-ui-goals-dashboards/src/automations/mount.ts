/** Source-safe automation editor registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { AutomationRuleDetailProps, AutomationRuleProposalProps } from '@moonweaveai/dsh-client-ui-schedule/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { createElement, type ReactNode } from 'react'
import { memberPage } from '../client/member-page.ts'
import { Automations } from './Automations.tsx'
import { en, zh, NS, type AutomationsKey } from './locales.ts'
import { RuleProposal } from './RuleProposal.tsx'
import type { AutomationsPort } from './port.ts'
import { createRuleSource } from './rule-source.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Automation editor copy. */
    automations: AutomationsKey
  }
}

/**
 * Browser services required before the editor is mounted. `scheduleAutomationRules` is the Automations page's
 * rule registry, which the Schedule UI plugin provides; without that plugin no rule list is mounted.
 */
export const inject = ['locale', 'remote.automationsPage', 'uiSpaceMemberAccess', 'scheduleAutomationRules']

/**
 * Register the editor, its dictionaries, and its rule provider through reversible contributions. The rules appear
 * in the Automations page of the Schedule UI plugin; this plugin registers no sidebar entry or main panel.
 * @param ctx - browser context with the declared services.
 */
export function registerAutomations(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: automation dictionaries')
  const t = ctx.locale.bind(NS)
  const port = ctx.get('remote.automationsPage') as AutomationsPort
  const access = ctx.uiSpaceMemberAccess
  const Detail = memberPage(
    access,
    (props: AutomationRuleDetailProps & { readonly accessSignal?: AbortSignal }): ReactNode => createElement(Automations, {
      port,
      t,
      accessSignal: props.accessSignal,
      detail: { ruleId: props.ruleId, onClose: props.onClose, onChanged: props.onChanged, onDirtyChange: props.onDirtyChange },
    }),
    () => t('error.unauthenticated'),
  )
  const Proposal = port.readProposal === undefined || port.decideProposal === undefined ? undefined : memberPage(
    access,
    (props: AutomationRuleProposalProps & { readonly accessSignal?: AbortSignal }): ReactNode => createElement(RuleProposal, {
      request: { sessionId: props.sessionId, seq: props.seq },
      accessSignal: props.accessSignal,
      port,
      t,
    }),
    () => t('error.unauthenticated'),
  )
  const source = createRuleSource({ port, access, t, Detail, ...(Proposal === undefined ? {} : { Proposal }) })
  ctx.effect(() => ctx.scheduleAutomationRules.register(source), 'client-ui-goals-dashboards: automation rule provider')
}
