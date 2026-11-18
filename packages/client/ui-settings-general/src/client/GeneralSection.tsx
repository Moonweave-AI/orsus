/** The General section: one column rendering feature-owned item contributions. */
import { Fragment } from 'react'
import type { PropsRenderSlots, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import css from './GeneralSection.module.css'

/** Full component props: section owner share plus item render share. */
export type GeneralSectionComponentProps =
  PropsRuntime<'settings.section'> & PropsRenderSlots<'settings.general.item'>

/**
 * Render the General section content column.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the section element tree.
 */
export function GeneralSection({ renderSlot, generalItemIds }: GeneralSectionComponentProps) {
  return (
    <div className={css.section}>
      {generalItemIds === undefined ? renderSlot('settings.general.item', {}) : generalItemIds.map(id =>
        <Fragment key={id}>{renderSlot('settings.general.item', {}, { only: id })}</Fragment>)}
    </div>
  )
}
