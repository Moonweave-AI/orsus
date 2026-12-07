/** Capability request cards of the Session chrome: one card per repeatable capability the agent may ask to use. */
import type { ReactNode } from 'react'
import { IconCodeOutlineRegular, IconShieldOutlineRegular, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

/** Repeatable capabilities a Session asks to use, in display order. */
export const REQUEST_CAPABILITIES = ['run-code', 'terminal-input', 'plugin-write', 'widen-run'] as const

/** One of {@link REQUEST_CAPABILITIES}. */
export type RequestCapability = typeof REQUEST_CAPABILITIES[number]

/** Scope a member chooses when granting from a card. */
export type GrantScope = 'session' | 'hour'

/** Grant a member chose: the capability and how long it lasts. */
export interface GrantChoice {
  /** Capability the allowance covers. */
  readonly capability: string
  /** How long the allowance lasts. */
  readonly scope: GrantScope
}

/**
 * Localized name of a capability.
 * @param t - Session chrome translator.
 * @param capability - Capability key of an allowance or request.
 * @returns the name for the four known capabilities, and the raw key for any other.
 */
export function capabilityLabel(t: SessionTranslate, capability: string): string {
  switch (capability) {
    case 'run-code': return t('runCodeInTheSandbox')
    case 'terminal-input': return t('typeIntoTheTerminal')
    case 'plugin-write': return t('writeThroughAPlugin')
    case 'widen-run': return t('widenTheRun')
    default: return capability
  }
}

function capabilityNote(t: SessionTranslate, capability: RequestCapability): string {
  switch (capability) {
    case 'run-code': return t('commandsRunInTheSandbox')
    case 'terminal-input': return t('sendsKeystrokesToARunning')
    case 'plugin-write': return t('letsAPluginChangeThe')
    case 'widen-run': return t('letsOneRunGoBeyond')
  }
}

/**
 * Cards offering to grant each capability to the Session agent. A card whose capability already has an active allowance
 * shows no grant buttons.
 * @param props - agent name, capabilities already granted, copy, and the grant callback. Members only: `viewer` disables the buttons.
 * @returns the card list.
 */
export function CapabilityRequests({ agentName, granted, viewer, t, onGrant }: {
  readonly agentName: string
  readonly granted: ReadonlySet<string>
  readonly viewer: boolean
  readonly t: SessionTranslate
  readonly onGrant: (choice: GrantChoice) => void
}): ReactNode {
  return (
    <div className={css.requests}>
      {REQUEST_CAPABILITIES.map((capability) => {
        const name = capabilityLabel(t, capability)
        const Icon = capability === 'run-code' || capability === 'terminal-input' ? IconCodeOutlineRegular : IconShieldOutlineRegular
        return (
          <div className={css.request} key={capability} data-capability={capability}>
            <span className={css.requestIcon}><Icon size={14} /></span>
            <span className={css.grow}>
              <span className={css.requestTitle}>{t('wantsTo', { agentName, name })}</span>
              <span className={css.caption}>{capabilityNote(t, capability)}</span>
            </span>
            {granted.has(capability)
              ? <lab.Badge v="success">{t('allowed')}</lab.Badge>
              : (
                <span className={css.requestActions}>
                  <lab.Button size="xs" v="ghost" disabled={viewer} aria-label={t('allowForThisSession', { name })}
                    onClick={() => { onGrant({ capability, scope: 'session' }) }}>{t('session')}</lab.Button>
                  <lab.Button size="xs" v="ghost" disabled={viewer} aria-label={t('allowForHour', { name })}
                    onClick={() => { onGrant({ capability, scope: 'hour' }) }}>{t('hour')}</lab.Button>
                </span>
              )}
          </div>
        )
      })}
    </div>
  )
}
