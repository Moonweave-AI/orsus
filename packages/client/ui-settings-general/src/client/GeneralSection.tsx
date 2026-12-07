/** The General section: one column rendering feature-owned item contributions. */
import { Fragment } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import css from './GeneralSection.module.css'

/** Full component props: section owner share plus item render share. */
export type GeneralSectionComponentProps =
  PropsRuntime<'settings.section'> & PropsRenderSlots<'settings.general.item'> & PropsLocale<'settings'>

/**
 * Render the General section content column.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the section element tree.
 */
export function GeneralSection({ renderSlot, generalItemIds, fullPage, t }: GeneralSectionComponentProps) {
  if (fullPage && generalItemIds?.includes('current-version')) {
    const showWeekStart = generalItemIds.includes('week-start')
    const showSettingsFile = generalItemIds.includes('settings-file')
    const advanced = generalItemIds.filter(id => id !== 'week-start' && id !== 'current-version' && id !== 'settings-file')
    return <div className={css.sections}>
      {showWeekStart && <section className={css.section}>
        <h3>{t('general.work')}</h3>
        <div className={css.card}>
          {renderSlot('settings.general.item', { fullPage }, { only: 'week-start' })}
        </div>
      </section>}
      <section className={css.section}>
        <h3>{t('general.about')}</h3>
        <div className={css.card}>
          {renderSlot('settings.general.item', { fullPage }, { only: 'current-version' })}
          {showSettingsFile && renderSlot('settings.general.item', { fullPage }, { only: 'settings-file' })}
        </div>
      </section>
      {advanced.length > 0 && <details className={css.advanced}>
        <summary>{t('general.advanced')}</summary>
        <div className={css.card}>
          {advanced.map(id => <Fragment key={id}>{renderSlot('settings.general.item', { fullPage }, { only: id })}</Fragment>)}
        </div>
      </details>}
    </div>
  }
  return (
    <div className={css.section}>
      <div className={css.card}>
        {generalItemIds === undefined ? renderSlot('settings.general.item', fullPage ? { fullPage } : {}) : generalItemIds.map(id =>
          <Fragment key={id}>{renderSlot('settings.general.item', fullPage ? { fullPage } : {}, { only: id })}</Fragment>)}
      </div>
    </div>
  )
}
