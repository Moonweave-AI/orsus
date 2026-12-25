/** Display-only release marking; the catalog and selected route remain unchanged. */
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Tag } from '@moonweaveai/orsus-client-ui-primitives'
import css from './OrsusModelLabel.module.css'

const MODEL_NAME = 'DeepSeek-V4.1-Flash'

/**
 * Render the fixed 1017 release label for recognized official Flash entries.
 * @param props - Provider and model identity plus the model namespace dictionary.
 * @returns The base name with a badge, or the untouched catalog name.
 */
export function OrsusModelLabel({ provider, model, t }:
  PropsRuntime<'conversation.input.model.label'> & PropsLocale<'model'>,
) {
  const official = provider.id === 'orsus-account' || provider.id === 'orsus-official'
  if (!official || model.id !== 'deepseek-flash' || model.name !== MODEL_NAME) return model.name
  return <span className={css.label}>
    <span className={css.name}>{model.name}</span>{' '}<Tag className={css.badge} tone="info">{t('releaseBadge.1017')}</Tag>
  </span>
}
