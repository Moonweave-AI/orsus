/**
 * The web-search settings section: the SearXNG instance origin.
 */

import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import { SettingsForm, SettingsValueField } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { formLabels } from './locales.ts'
import type { WebSearchCardFace } from './web-search-card-controller.ts'

/** Props the renderer binds for the web-search settings section. */
export type WebSearchCardProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.webSearch'>
  & InjectFace<WebSearchCardFace>

/**
 * Render the web-search provider's settings form.
 * @param props - locale copy, the form snapshot, and its actions.
 * @returns the settings form.
 */
export function WebSearchCard(props: WebSearchCardProps) {
  const { t } = props
  const state = props.useWebSearchCard(snapshot => snapshot)
  const disabled = !state.writable || state.saving
  return (
    <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      <SettingsValueField
        id="plugin-config-web-search-endpoint"
        label={t('baseUrl')}
        hint={t('baseUrlHint')}
        overriddenLabel={t('overridden')}
        resetLabel={t('reset')}
        invalidLabel={t('invalid')}
        disabled={disabled}
        {...state.baseURL}
        onEdit={(text) => { props.edit('baseURL', text) }}
        onReset={() => { props.resetField('baseURL') }}
      />
    </SettingsForm>
  )
}
