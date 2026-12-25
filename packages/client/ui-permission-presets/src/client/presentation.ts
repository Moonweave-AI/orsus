/** Shared browser-safe preset labels and descriptions; the permission UI supplies its locale callback. */
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { AUTO_REVIEW_PRESET } from '@moonweaveai/orsus-permission-presets/client'
import type { PERMISSION_ACCESS_NS } from './locales.ts'

export {
  AUTO_REVIEW_PRESET, displayPermissionPreset, displayPermissionPresetDescription, displayPresetName, FULL_ACCESS_PRESET,
} from '@moonweaveai/orsus-permission-presets/client'
export type {
  PermissionPresetDescriptionKey, PermissionPresetLabelKey,
} from '@moonweaveai/orsus-permission-presets/client'

/** Copy of the confirmation shown before a mode that runs without a sandbox. */
export interface RiskCopy {
  readonly title: string
  readonly description: string
  readonly acknowledgeLabel: string
  readonly confirmLabel: string
}

/**
 * Choose the confirmation copy of a mode that runs without a sandbox.
 * @param preset - the picked preset; every value except Auto review reads the Full access copy.
 * @param t - the current-session picker's locale callback.
 * @returns the title, description, acknowledgement and confirm labels.
 */
export function riskCopy(preset: string | null, t: TranslateNS<typeof PERMISSION_ACCESS_NS>): RiskCopy {
  return preset === AUTO_REVIEW_PRESET
    ? {
      title: t('auto.confirm.title'), description: t('auto.confirm.description'),
      acknowledgeLabel: t('auto.confirm.acknowledge'), confirmLabel: t('auto.confirm.enable'),
    }
    : {
      title: t('confirm.title'), description: t('confirm.description'),
      acknowledgeLabel: t('confirm.acknowledge'), confirmLabel: t('confirm.enable'),
    }
}
