/** Display-only release marking; the catalog and selected route remain unchanged. */
import type { PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-model-selection/client'
import { Tag } from '@moonweaveai/cantilune-client-ui-primitives'
import css from './CantiluneModelLabel.module.css'

const MODEL_NAME = 'DeepSeek-V4.1-Flash'

/**
 * Render the fixed 1017 release label for recognized official Flash entries.
 * @param props - Provider and model identity plus the badge dictionary.
 * @returns The base name with a badge, or the untouched catalog name.
 */
export function CantiluneModelLabel({ provider, model, t }:
  PropsRuntime<'conversation.input.model.label'> & PropsLocale<'cantilune-model-label-1017'>,
) {
  const official = provider.id === 'cantilune-account' || provider.id === 'cantilune-official'
  if (!official || model.id !== 'deepseek-flash' || model.name !== MODEL_NAME) return model.name
  return <span className={css.label}>
    <span>{model.name}</span>{' '}<Tag tone="info">{t('badge.label')}</Tag>
  </span>
}
