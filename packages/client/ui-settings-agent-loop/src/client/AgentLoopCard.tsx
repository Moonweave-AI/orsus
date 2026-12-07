/** The agent loop's settings section: how many tool calls one step may run at once. */

import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import { SettingsForm, SettingsValueField } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { formLabels } from './locales.ts'
import type { AgentLoopCardFace } from './agent-loop-card-controller.ts'

/** Props the renderer binds for the agent-loop settings section. */
export type AgentLoopCardProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.agentLoop'>
  & InjectFace<AgentLoopCardFace>

/**
 * Render the agent loop's settings form.
 * @param props - locale copy, the form snapshot, and its actions.
 * @returns the settings form.
 */
export function AgentLoopCard(props: AgentLoopCardProps) {
  const { t } = props
  const state = props.useAgentLoopCard(snapshot => snapshot)
  return (
    <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      <SettingsValueField
        id="plugin-config-agent-loop-parallel"
        label={t('maxParallel')}
        hint={t('maxParallelHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalidNumber')}
        numeric
        disabled={!state.writable}
        {...state.maxParallelToolCalls}
        onEdit={(text) => { props.edit('maxParallelToolCalls', text) }}
        onReset={() => { props.resetField('maxParallelToolCalls') }}
      />
    </SettingsForm>
  )
}
